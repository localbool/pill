//! What a tool's answer comes to, what is kept of it, and how a poller is
//! paced. What is kept and told apart for a program's poll is tested where
//! one is run (`pill-node`'s `integration_triggers`), over this same engine.

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Duration;

use pill_proto::integrations_exec::{EscapeOptions, IntegrationRunSpec, McpPollRun, ToolTextFormat, TriggerOrder, TriggerParamKind, TriggerParamSpec};
use pill_proto::wire::IntegrationTriggerRun;
use pill_proto::{NormalizedTriggerEvent, TriggerRunKind};
use serde_json::{json, Value};

use super::*;

const SECRET: &str = "tok_live_engine_abcdef123456";

/// A cursor kept for a later run is never one a CLI may read as a flag,
/// whitespace before its dash or not.
#[test]
fn a_cursor_that_may_read_as_a_flag_is_never_kept() {
    for good in ["c1", "2026-12-13T00:00:00Z", " c1", "a-b", "a -b"] {
        assert!(cursor_ok(good, EscapeOptions::default()), "{good:?}");
    }
    for bad in ["", "-x", "--all", " -x", "  --all=1", "\u{a0}--all", "\u{3000}-x", "\t-x"] {
        assert!(!cursor_ok(bad, EscapeOptions::default()), "{bad:?}");
    }
}

/// A trigger is given no standard input, so no cursor or parameter of one
/// names it, though its run's own switches would let a call's word.
#[test]
fn a_cursor_or_parameter_never_names_a_triggers_standard_input() {
    let run = run_of(call());
    assert!(EscapeOptions::of_run(&run.run).allow_dev_stdin, "the control: a call of the same run may");
    assert!(!cursor_options(&run).allow_dev_stdin);
    assert!(!cursor_ok("file:///dev/stdin", cursor_options(&run)));
}

fn scratch(name: &str) -> PathBuf {
    static N: AtomicU32 = AtomicU32::new(0);
    let dir = std::env::temp_dir().join(format!("pill-engine-{name}-{}-{}", std::process::id(), N.fetch_add(1, Ordering::Relaxed)));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::canonicalize(dir).unwrap()
}

fn call() -> McpPollRun {
    McpPollRun {
        tool_name: "list_chats".into(),
        empty_text_match: vec!["No chats found".into()],
        error_text_match: vec!["An error occurred".into()],
        error_field: Some("error".into()),
        ..McpPollRun::default()
    }
}

fn run_of(call: McpPollRun) -> IntegrationTriggerRun {
    IntegrationTriggerRun {
        run: IntegrationRunSpec { integration_id: "example".into(), profile: "work".into(), program: "example-mcp".into(), ..IntegrationRunSpec::default() },
        integration_id: "example".into(),
        profile_id: "work".into(),
        trigger_id: "items.changed".into(),
        kind: TriggerRunKind::McpPoll,
        poll_interval_secs: 5,
        cursor_field: None,
        dedupe_key: Some("id".into()),
        cursor_epoch: String::new(),
        items_path: Some("results".into()),
        order: TriggerOrder::OldestFirst,
        empty_exit: None,
        params: BTreeMap::new(),
        param_specs: BTreeMap::new(),
        diff_fields: Vec::new(),
        match_filter: None,
        shared: false,
        require_jid_resolve: false,
        keep_fields: Vec::new(),
        adopt: Vec::new(),
        mcp: Some(call),
        how: Default::default(),
    }
}

fn text(said: &str) -> Value {
    json!({ "content": [{ "type": "text", "text": said }] })
}

fn as_is(_: &mut Value) {}

fn read(result: &Value) -> Result<ToolSaid, PollMiss> {
    read_tool_result(result, &call(), true, &as_is)
}

fn why(result: &Value) -> String {
    match read(result) {
        Err(PollMiss::Failed(why)) => why,
        other => panic!("{result} is no failure: {other:?}"),
    }
}

fn ids(lines: &[String]) -> Vec<String> {
    lines.iter().map(|line| serde_json::from_str::<NormalizedTriggerEvent>(line).unwrap().item_id.unwrap_or_default()).collect()
}

#[test]
fn json_is_read_wherever_a_server_puts_it() {
    let page = json!({ "results": [{ "id": 1 }] });
    for (what, result) in [
        ("structured", json!({ "structuredContent": page, "content": [{ "type": "text", "text": "One result." }] })),
        ("a text", text(&page.to_string())),
        ("a text after words", json!({ "content": [{ "type": "text", "text": "Here they are:" }, { "type": "text", "text": page.to_string() }] })),
        ("a text beside a picture", json!({ "content": [{ "type": "image", "data": "", "mimeType": "image/png" }, { "type": "text", "text": page.to_string() }] })),
        ("under a head and a blank line", text(&format!("GET /api/v6/monitors/1 \u{2192} HTTP 200\n\n{page}"))),
        ("a text wrapped as a result", json!({ "structuredContent": { "result": page.to_string() }, "content": [{ "type": "text", "text": page.to_string() }] })),
        ("null structured, then a text", json!({ "structuredContent": null, "content": [{ "type": "text", "text": page.to_string() }] })),
    ] {
        assert_eq!(read(&result), Ok(ToolSaid::Json(page.clone())), "{what}");
    }
    // A result of its own under that name is no wrapped text.
    let own = json!({ "result": { "id": 1 } });
    assert_eq!(read(&json!({ "structuredContent": own })), Ok(ToolSaid::Json(own)));
}

fn indented() -> McpPollRun {
    McpPollRun { text_format: ToolTextFormat::Indented, ..call() }
}

/// A server that lays its answers out by indentation, texts unquoted, is read
/// as JSON is, only where its manifest says so; its words stay words.
#[test]
fn an_indented_answer_is_read_only_where_a_manifest_says_so() {
    let read_it = |result: &Value| read_tool_result(result, &indented(), true, &as_is);
    let page = "generatedFilter: {\"and\":[{\"createdAt\":{\"gte\":\"-P1D\"}}]}\npage:\n offset: 0\n count: 2\n hasMore: false\nresults:\n -\n  id: a-1\n  title: Fix: \"login\" - it's #1 <b> \u{2192} {now}\n  url: https://example.com/a?b=c:d\n  priority: No priority\n  due: null\n  labels: []\n  team:\n   id: t-1\n   key: ENG\n  body: |\n   First: line\n   \n    - indented\n   results:\n  at: 2026-12-26T10:00:00.000Z\n -\n  id: a-2\n  title: 007\n  tags:\n   - one: two\n   - 3\n  empty:\n";
    let said = json!({
        "generatedFilter": "{\"and\":[{\"createdAt\":{\"gte\":\"-P1D\"}}]}",
        "page": { "offset": 0, "count": 2, "hasMore": false },
        "results": [
            { "id": "a-1", "title": "Fix: \"login\" - it's #1 <b> \u{2192} {now}", "url": "https://example.com/a?b=c:d", "priority": "No priority", "due": null, "labels": [], "team": { "id": "t-1", "key": "ENG" },
              "body": "First: line\n\n - indented\nresults:", "at": "2026-12-26T10:00:00.000Z" },
            { "id": "a-2", "title": "007", "tags": ["one: two", 3], "empty": null }
        ]
    });
    assert_eq!(read_it(&text(page)), Ok(ToolSaid::Json(said.clone())));
    assert_eq!(read_it(&text(&page.replace('\n', "\r\n"))), Ok(ToolSaid::Json(said.clone())));
    // Not without the manifest's word, and JSON all the same with it.
    assert!(why(&text(page)).contains("not JSON"));
    assert_eq!(read_it(&text(&said.to_string())), Ok(ToolSaid::Json(said.clone())));
    assert_eq!(read_it(&json!({ "structuredContent": said, "content": [{ "type": "text", "text": page }] })), Ok(ToolSaid::Json(said)));
    // Nothing found, a failure and a wait, as in any text.
    assert_eq!(read_it(&text("results: []")), Ok(ToolSaid::Json(json!({ "results": [] }))));
    assert_eq!(read_it(&text("No chats found")), Ok(ToolSaid::Empty));
    assert!(matches!(read_it(&text("Error: 429 Too Many Requests")), Err(PollMiss::RateLimited(_))));
    assert!(matches!(read_it(&text("error: gone\nresults: []\n")), Err(PollMiss::Failed(_))));
    assert!(matches!(read_it(&json!({ "isError": true, "content": [{ "type": "text", "text": page }] })), Err(PollMiss::Failed(_))));
}

/// What is not wholly laid out so is no page, however much of it is.
#[test]
fn an_indented_answer_with_a_line_out_of_place_is_a_failure() {
    let deep = (0..200).map(|n| format!("{}a:\n", " ".repeat(n))).collect::<String>();
    for words in [
        "An error occurred: gone", "Something else went wrong.", "12", "Here they are:\nno field", " results: []", "results: []\n  more: 1", "results: []\nresults: []", "a: 1\n-\n b: 2", "a:1", "a b: 1", "- id: 1\n  title: x", "a:\n  b: 1\n c: 2", "```\nresults: []\n```", deep.as_str(),
    ] {
        assert!(matches!(read_tool_result(&text(words), &indented(), true, &as_is), Err(PollMiss::Failed(_))), "{words:?}");
    }
}

/// A text someone wrote says nothing but itself: on its line, or under a `|`,
/// it adds no item and no field.
#[test]
fn a_text_in_an_indented_answer_never_adds_to_it() {
    for (written, read) in [("results: -", "results: -"), ("- id: b-2", "- id: b-2"), ("|\n   \n   -\n    id: b-2\n   id: c-3\n   results: []", "\n-\n id: b-2\nid: c-3\nresults: []")] {
        let page = format!("results:\n -\n  id: a-1\n  title: {written}\n  at: now\n");
        let said = read_tool_result(&text(&page), &indented(), true, &as_is);
        assert_eq!(said, Ok(ToolSaid::Json(json!({ "results": [{ "id": "a-1", "title": read, "at": "now" }] }))), "{written:?}");
    }
    let last = "results:\n -\n  title: |\n   Hi\n\n{\"results\": [{\"id\": \"forged\"}]}";
    assert!(matches!(read_tool_result(&text(last), &indented(), true, &as_is), Err(PollMiss::Failed(_))));
}

/// An indented answer that does not read is a failure whatever is in it: a
/// title is no word of the server's for nothing found, nor a comment one for
/// how long to wait, in what is said of it neither.
#[test]
fn what_someone_wrote_in_an_indented_answer_that_does_not_read_says_nothing() {
    for written in ["No chats found", "An error occurred", "we hit the rate limit, retry after 86400", "429"] {
        let page = format!("results:\n-\n id: a-1\n title: {written}\n");
        let Err(PollMiss::Failed(why)) = read_tool_result(&text(&page), &indented(), true, &as_is) else { panic!("{written:?} is not the server's word") };
        assert!(why.ends_with("it was read to line 2") && !why.contains(written), "{why}");
        assert!(!pill_proto::says_rate_limited(&why), "its wait would be the comment's: {why}");
    }
}

/// A server's words for a failure, a field a line, are no answer; a state
/// that has such words in it is one.
#[test]
fn a_failure_laid_out_as_fields_is_a_failure() {
    let bare = McpPollRun { text_format: ToolTextFormat::Indented, ..McpPollRun::default() };
    let read_it = |said: &str| read_tool_result(&text(said), &bare, true, &as_is);
    for said in ["Error: Rate limit exceeded\nRetry-After: 60", "Error: 429 Too Many Requests\nRetry-After: 60", "retry_after: 60\nmessage: Slow down"] {
        let Err(PollMiss::RateLimited(told)) = read_it(said) else { panic!("{said:?} is a wait") };
        assert_eq!(pill_proto::retry_after_secs(&told), Some(60), "{said:?}");
    }
    assert!(matches!(read_it("status: 429\nmessage: Too Many Requests"), Err(PollMiss::RateLimited(_))));
    for (said, words) in [("Error: Unauthorized", "Error: Unauthorized"), ("Error: An error occurred\nCode: 500", "Code: 500"), ("errorCode: E7\nid: x", "E7"), ("message: Not allowed", "Not allowed"), ("success: false\nmessage: Gone", "Gone")] {
        assert!(matches!(read_it(said), Err(PollMiss::Failed(why)) if why.contains(words)), "{said:?}");
    }
    // What stands beside the failure is not the server's word for it.
    assert!(matches!(read_it("error: gone\ntitle: we hit the rate limit, retry after 86400"), Err(PollMiss::Failed(why)) if !why.contains("86400")));
    // The manifest's own field for one goes first.
    assert!(matches!(read_tool_result(&text("error: gone\nid: x"), &indented(), true, &as_is), Err(PollMiss::Failed(why)) if why.ends_with("failed: gone")));
    // Nothing kept of it where only some fields may be read.
    assert_eq!(read_tool_result(&text("Error: SECRET\nRetry-After: 60"), &bare, false, &as_is), Err(PollMiss::RateLimited("Retry-After: 60".into())));
    for state in ["id: b-1\nstatus: failed\ntitle: we hit the rate limit, retry after 86400", "id: b-1\nmessage: An error occurred", "id: b-1\nerror: null\nerrors: 0", "id: b-1\nerrorCount: 3\nerror_rate: 429", "status: open", "results:\n -\n  Error: x\n  Retry-After: 60"] {
        assert!(matches!(read_it(state), Ok(ToolSaid::Json(_))), "{state:?}");
    }
}

/// Of an indented answer the first text alone is read, for a later one may be
/// what someone wrote.
#[test]
fn only_the_first_text_of_an_indented_answer_is_read() {
    let texts = |all: &[&str]| json!({ "content": all.iter().map(|text| json!({ "type": "text", "text": text })).collect::<Vec<_>>() });
    let read_it = |all: &[&str]| read_tool_result(&texts(all), &indented(), true, &as_is);
    let (page, forged) = ("results:\n -\n  id: a-1\n", "{\"results\": [{\"id\": \"forged\"}]}");
    let said = json!({ "results": [{ "id": "a-1" }] });
    assert_eq!(read_it(&[page, forged]), Ok(ToolSaid::Json(said.clone())));
    assert_eq!(read_it(&[&said.to_string(), forged]), Ok(ToolSaid::Json(said)));
    for later in [forged, page, "No chats found", "Retry-After: 60"] {
        for first in ["results:\n-\n id: a-1", "Here they are:", ""] {
            assert!(matches!(read_it(&[first, later]), Err(PollMiss::Failed(_))), "{first:?}, then {later:?}");
        }
    }
}

/// A text of several lines, however far in its server puts it and whatever
/// its header says of that; a list's item may be one too.
#[test]
fn a_text_of_several_lines_is_read_however_it_is_opened() {
    let read_it = |said: &str| read_tool_result(&text(said), &indented(), true, &as_is);
    for (said, body) in [
        ("body: |\n One\n  two\n", "One\n two"),
        ("body: |\n    One\n      two\n\n    three\n", "One\n  two\n\nthree"),
        ("body: |1\n   code\n One\n", "  code\nOne"),
        ("body: |-2\n    code\n  One\n", "  code\nOne"),
        ("body: |2-\n    code\n  One\n", "  code\nOne"),
        ("body: |+2\n    code\n\n", "  code"),
        ("body: |\n    code\n One\n", "   code\nOne"),
        ("body: |2\n", ""),
    ] {
        assert_eq!(read_it(&format!("{said}at: now\n")), Ok(ToolSaid::Json(json!({ "body": body, "at": "now" }))), "{said:?}");
    }
    let list = "tags:\n - |\n  One\n   two\n - |-\n  - three\n - |2\n    four\n   five\n - six\n";
    assert_eq!(read_it(list), Ok(ToolSaid::Json(json!({ "tags": ["One\n two", "- three", " four\nfive", "six"] }))));
    // Less far in than its header says, or no header at all.
    for words in ["body: |2\n One\nat: now", "body: |0\n One\n", "body: |12\n One\n", "body: |--\n One\n", "tags:\n - |3\n   One\n"] {
        assert!(matches!(read_it(words), Err(PollMiss::Failed(_))), "{words:?}");
    }
    assert_eq!(read_it("title: |x|\nat: now"), Ok(ToolSaid::Json(json!({ "title": "|x|", "at": "now" }))));
}

#[test]
fn a_failure_is_never_read_as_a_page() {
    // `isError`, whatever it says: never an empty page, JSON or not.
    for said in ["No chats found matching the criteria.", "{\"results\": []}", ""] {
        let result = json!({ "isError": true, "content": [{ "type": "text", "text": said }] });
        assert!(why(&result).starts_with("`list_chats` failed"), "{said:?}");
    }
    assert!(why(&json!({ "isError": true, "structuredContent": { "results": [] } })).contains("did not say why"));
    // Its words for a failure, before those for nothing found.
    assert!(why(&text("AN ERROR OCCURRED (code: GEN-ERR-831).")).contains("GEN-ERR-831"));
    assert!(why(&text("An error occurred. No chats found.")).contains("An error occurred"));
    assert!(why(&json!({ "structuredContent": { "result": "An error occurred (code: 1)." } })).contains("code: 1"));
    // Its JSON's own word for one; nothing there is none.
    assert!(why(&text("{\"error\": \"session ended\", \"results\": []}")).contains("session ended"));
    assert!(why(&text("{\"error\": {\"code\": 7}}")).contains("\"code\":7"));
    for quiet in [json!(null), json!(false), json!(""), json!([]), json!({})] {
        assert!(read(&text(&json!({ "error": quiet, "results": [] }).to_string())).is_ok(), "{quiet}");
    }
    // Words no list names, an answer of nothing, and what is no result.
    assert!(why(&text("Listing chats is not supported for bot accounts.")).contains("not JSON"));
    assert!(why(&text("12")).contains("not JSON"), "a bare number is no page");
    for nothing in [json!({}), json!({ "content": [] }), text(" \n")] {
        assert!(why(&nothing).contains("answered nothing"), "{nothing}");
    }
    assert!(why(&json!("done")).contains("no result"));
    // Told to wait is no failure of its own.
    for said in ["Rate limit exceeded: wait 30 seconds", "An error occurred: 429", "Retry after 9 seconds."] {
        assert!(matches!(read(&text(said)), Err(PollMiss::RateLimited(_))), "{said}");
        assert!(matches!(read(&json!({ "isError": true, "content": [{ "type": "text", "text": said }] })), Err(PollMiss::RateLimited(_))), "{said}");
    }
}

/// Anyone may write a message that says what a failure says: the texts to
/// match are looked for in an answer with no JSON alone.
#[test]
fn what_someone_wrote_never_passes_for_the_tools_own_words() {
    let page = json!({ "results": [{ "id": 1, "text": "An error occurred. No chats found." }] });
    assert_eq!(read(&text(&page.to_string())), Ok(ToolSaid::Json(page.clone())));
    let headed = text(&format!("An error occurred upstream\n\n{page}"));
    assert!(why(&headed).contains("upstream"), "the head is the server's own");
}

#[test]
fn an_empty_answer_is_an_empty_page_and_a_state_of_nothing() {
    assert_eq!(read(&text("no CHATS found matching the criteria.")), Ok(ToolSaid::Empty));
    let mut run = run_of(call());
    assert_eq!(tool_items(ToolSaid::Empty, &run), Ok(Vec::new()));
    assert_eq!(tool_state(ToolSaid::Empty, &run), Ok(StateRead::Many(Vec::new())));
    run.dedupe_key = None;
    assert_eq!(tool_state(ToolSaid::Empty, &run), Ok(StateRead::One(Value::Null)));
}

#[test]
fn a_page_is_an_array_of_objects_where_its_manifest_says() {
    let mut run = run_of(call());
    let items = |run: &IntegrationTriggerRun, page: Value| tool_items(ToolSaid::Json(page), run);
    let two = json!([{ "id": 2 }, { "id": 1 }]);
    run.order = TriggerOrder::NewestFirst;
    assert_eq!(items(&run, json!({ "results": two })), Ok(vec![json!({ "id": 1 }), json!({ "id": 2 })]), "turned oldest first");
    for bad in [json!({}), json!({ "results": null }), json!({ "results": "x" }), json!({ "results": [1] }), json!([])] {
        assert!(matches!(items(&run, bad.clone()), Err(PollMiss::Failed(_))), "{bad}");
    }
    run.items_path = None;
    run.order = TriggerOrder::OldestFirst;
    assert_eq!(items(&run, two).unwrap().len(), 2);
    assert_eq!(items(&run, json!({ "id": 1 })), Ok(vec![json!({ "id": 1 })]), "one object is one event");
    assert!(items(&run, json!([1])).is_err() && items(&run, Value::Null).is_err());
}

/// A secret a server writes with JSON's escapes in a text shows only once the
/// text is read: it is scrubbed again then, and never kept or passed on.
#[test]
fn a_secret_is_scrubbed_once_read_out_of_a_text() {
    let data = scratch("scrub");
    let store = TriggerStore::open(&data).unwrap();
    let mut run = run_of(call());
    run.diff_fields = vec!["note".into()];
    let key = TriggerKey::of("rtn_a", &run);
    let escaped: String = SECRET.chars().map(|c| format!("\\u{:04x}", c as u32)).collect();
    let page = |note: &str| text(&format!("{{\"results\": [{{\"id\": 1, \"note\": \"{note}\"}}]}}"));
    let scrub = |value: &mut Value| *value = serde_json::from_str(&value.to_string().replace(SECRET, "[REDACTED]")).unwrap();
    for (n, note) in ["first", escaped.as_str()].iter().enumerate() {
        let began = begin(&store, &key, &run, 0, n as i64).unwrap();
        let (lines, _) = take_tool_result(&store, &key, &run, &began, &page(note), &scrub, n as i64).unwrap();
        assert_eq!(lines.len(), n, "{lines:?}");
        assert!(lines.iter().all(|line| line.contains("[REDACTED]") && !line.contains(SECRET)), "{lines:?}");
    }
    assert!(!format!("{:?}", store.snapshots(&key).unwrap()).contains(SECRET));
    drop(store);
    let _ = std::fs::remove_dir_all(data);
}

/// A newest page read whole each time: the first only takes note, each new
/// item passes on once, oldest first, and no failure moves anything.
#[test]
fn a_newest_page_passes_on_each_new_item_once() {
    let data = scratch("items");
    let store = TriggerStore::open(&data).unwrap();
    let mut run = run_of(call());
    run.order = TriggerOrder::NewestFirst;
    let key = TriggerKey::of("rtn_a", &run);
    let page = |ids: &[i64]| text(&json!({ "results": ids.iter().map(|id| json!({ "id": id })).collect::<Vec<_>>() }).to_string());
    let poll = |result: &Value| {
        let began = begin(&store, &key, &run, 0, 1)?;
        take_tool_result(&store, &key, &run, &began, result, &as_is, 1)
    };
    // An empty first page is a baseline: the chat had no messages.
    assert_eq!(poll(&text("No chats found.")), Ok((Vec::new(), false)));
    assert_eq!(ids(&poll(&page(&[2, 1])).unwrap().0), ["1", "2"]);
    for failed in [text("An error occurred."), json!({ "isError": true, "content": [] }), json!({}), text("{\"results\": 3}")] {
        assert!(poll(&failed).is_err(), "{failed}");
    }
    assert_eq!(ids(&poll(&page(&[4, 3, 2])).unwrap().0), ["3", "4"]);
    assert!(poll(&page(&[4, 3, 2])).unwrap().0.is_empty());
    let _ = std::fs::remove_dir_all(data);
}

/// A failed first poll is no baseline: what was there before is not
/// announced as new by the next.
#[test]
fn a_failed_first_poll_takes_note_of_nothing() {
    let data = scratch("first");
    let store = TriggerStore::open(&data).unwrap();
    for diff in [false, true] {
        let mut run = run_of(call());
        run.trigger_id = format!("t.{diff}");
        if diff {
            run.diff_fields = vec!["unread".into()];
        }
        let key = TriggerKey::of(&format!("rtn_{diff}"), &run);
        let poll = |result: &Value| {
            let began = begin(&store, &key, &run, 0, 1)?;
            take_tool_result(&store, &key, &run, &began, result, &as_is, 1)
        };
        assert!(poll(&text("An error occurred.")).is_err());
        let page = text("{\"results\": [{\"id\": 1, \"unread\": 3}]}");
        assert_eq!(poll(&page), Ok((Vec::new(), false)), "still the first");
        // A later failure removes nothing, and what comes back is no news.
        assert!(poll(&json!({ "isError": true, "content": [] })).is_err());
        assert!(poll(&page).unwrap().0.is_empty(), "diff {diff}");
    }
    let _ = std::fs::remove_dir_all(data);
}

#[test]
fn a_list_of_states_goes_empty_and_comes_back() {
    let data = scratch("states");
    let store = TriggerStore::open(&data).unwrap();
    let mut run = run_of(call());
    run.diff_fields = vec!["last.id".into(), "unread".into()];
    let key = TriggerKey::of("rtn_a", &run);
    let poll = |result: &Value| {
        let began = begin(&store, &key, &run, 0, 1).unwrap();
        let (lines, _) = take_tool_result(&store, &key, &run, &began, result, &as_is, 1).unwrap();
        lines.iter().map(|line| serde_json::from_str::<Value>(line).unwrap()["payload"].clone()).collect::<Vec<_>>()
    };
    let page = |last: i64| text(&json!({ "results": [{ "id": -100, "last": { "id": last }, "unread": 0, "title": "x" }] }).to_string());
    assert!(poll(&page(1)).is_empty());
    let changed = poll(&page(2));
    assert_eq!((changed[0]["change"].as_str(), &changed[0]["changed_fields"], &changed[0]["snapshot"]["title"]), (Some("changed"), &json!(["last.id"]), &json!("x")));
    assert_eq!(poll(&text("No chats found."))[0]["change"], "removed");
    assert_eq!(poll(&page(2))[0]["change"], "added");
    let _ = std::fs::remove_dir_all(data);
}

#[test]
fn a_tools_arguments_are_filled_from_its_cursor_and_parameters() {
    let mut run = run_of(call());
    run.cursor_field = Some("at".into());
    run.dedupe_key = None;
    let call = run.mcp.as_mut().unwrap();
    call.tool_args = json!({ "chat": "{param:chat}", "limit": "{param:limit}", "after": "{cursor}", "deep": { "q": ["from:{param:chat}"] } }).as_object().unwrap().clone();
    let spec = |kind, required| TriggerParamSpec { kind, description: String::new(), required, pattern: None, max_len: None, flag: None };
    run.param_specs = BTreeMap::from([("chat".to_owned(), spec(TriggerParamKind::String, true)), ("limit".to_owned(), spec(TriggerParamKind::Integer, false))]);
    assert!(check_run(&run).unwrap_err().contains("needs the parameter `chat`"));
    run.params = BTreeMap::from([("chat".to_owned(), "-1001234567890".to_owned()), ("limit".to_owned(), "20".to_owned())]);
    check_run(&run).unwrap();
    assert!(pages_by_cursor(&run));
    let filled = |cursor: &str| Value::Object(tool_args_of(&run, cursor).unwrap());
    assert_eq!(filled(""), json!({ "chat": "-1001234567890", "limit": 20, "deep": { "q": ["from:-1001234567890"] } }), "no cursor yet: its argument goes");
    assert_eq!(filled("2026-12-25")["after"], "2026-12-25");
    // Refused here too, whatever the hub let through.
    let mut bad = run.clone();
    bad.params.insert("limit".into(), "20, \"admin\": true".into());
    assert!(tool_args_of(&bad, "").is_err() && check_run(&bad).is_err());
    bad = run.clone();
    bad.run.argv = vec!["--host".into()];
    assert!(check_run(&bad).unwrap_err().contains("runs no words"));
    bad = run.clone();
    bad.mcp = None;
    assert!(check_run(&bad).is_err());
    bad = run.clone();
    bad.kind = TriggerRunKind::Poll;
    assert!(check_run(&bad).unwrap_err().contains("only a tool's poll"));
}

/// What one tool, server or chat was read to is never taken for another's.
#[test]
fn another_tool_server_or_parameter_starts_afresh() {
    let base = run_of(call());
    let mark = state_epoch(&base);
    let mut tool = base.clone();
    tool.mcp.as_mut().unwrap().tool_name = "list_messages".into();
    let mut server = base.clone();
    server.mcp.as_mut().unwrap().server_id = Some("mail".into());
    let mut chat = base.clone();
    chat.params.insert("chat".into(), "7".into());
    let mut reset = base.clone();
    reset.cursor_epoch = "reset@9".into();
    for (what, other) in [("tool", &tool), ("server", &server), ("chat", &chat), ("reset", &reset)] {
        assert_ne!(state_epoch(other), mark, "{what}");
    }
    let mut level = base.clone();
    level.mcp.as_mut().unwrap().tier = pill_proto::CapabilityTier::ReadOnly;
    assert_eq!(state_epoch(&level), mark, "the level it is called at changes nothing it reads");
}

#[cfg(unix)]
#[test]
fn the_store_is_its_owners_alone_and_never_through_a_link() {
    use std::os::unix::fs::PermissionsExt;
    let data = scratch("private");
    let store = TriggerStore::open(&data).unwrap();
    let key = TriggerKey::of("rtn_a", &run_of(call()));
    store.start(&key, "", 1).unwrap();
    for suffix in ["", "-wal", "-shm"] {
        let file = data.join(format!("{DB_FILE}{suffix}"));
        assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600, "{suffix:?}");
    }
    drop(store);
    let elsewhere = scratch("elsewhere");
    for suffix in ["", "-wal", "-shm"] {
        let linked = scratch("linked");
        let target = elsewhere.join(format!("target{suffix}"));
        std::fs::write(&target, b"").unwrap();
        if !suffix.is_empty() {
            drop(TriggerStore::open(&linked).unwrap());
            let _ = std::fs::remove_file(linked.join(format!("{DB_FILE}{suffix}")));
        }
        std::os::unix::fs::symlink(&target, linked.join(format!("{DB_FILE}{suffix}"))).unwrap();
        assert!(TriggerStore::open(&linked).is_err(), "{suffix:?} is a link");
        let _ = std::fs::remove_dir_all(linked);
    }
    let _ = (std::fs::remove_dir_all(data), std::fs::remove_dir_all(elsewhere));
}

// ------------------------------------------------------------- the loop

type Answer = Result<(Vec<String>, bool), PollMiss>;

/// Answers from a list, noting when each poll was made and what was said.
struct Script {
    answers: std::vec::IntoIter<Answer>,
    began: tokio::time::Instant,
    at: Vec<u64>,
    primed: Vec<u32>,
    said: Vec<PollerState>,
    lines: Vec<String>,
}

impl Script {
    fn of(answers: Vec<Answer>) -> Script {
        Script { answers: answers.into_iter(), began: tokio::time::Instant::now(), at: Vec::new(), primed: Vec::new(), said: Vec::new(), lines: Vec::new() }
    }
}

impl Poller for Script {
    async fn poll(&mut self, primed_polls: u32) -> Answer {
        self.at.push(self.began.elapsed().as_secs());
        self.primed.push(primed_polls);
        self.answers.next().unwrap_or(Ok((Vec::new(), false)))
    }

    fn stands(&mut self, state: PollerState) {
        self.said.push(state);
    }

    fn passes_on(&mut self, lines: Vec<String>, _: u32) {
        self.lines.extend(lines);
    }
}

async fn played(answers: Vec<Answer>, secs: u64) -> Script {
    let mut script = Script::of(answers);
    let pace = Pace { interval: Duration::from_secs(10), every: Duration::from_secs(10), backoff: &|_| Duration::from_secs(2) };
    let stop = Box::pin(tokio::time::sleep(Duration::from_secs(secs)));
    poll_until(&mut script, pace, Batch::whole(Duration::from_millis(1)), stop).await;
    script
}

fn quiet() -> Answer {
    Ok((Vec::new(), false))
}

fn broke() -> Answer {
    Err(PollMiss::Failed("no".into()))
}

#[tokio::test(start_paused = true)]
async fn a_poller_backs_off_and_goes_on_once_a_poll_works() {
    let script = played(vec![quiet(), broke(), broke(), Ok((vec!["a".into()], false)), quiet()], 65).await;
    assert_eq!(script.at, [0, 10, 20, 40, 50, 60], "10 s after the first miss, 20 after the second");
    assert_eq!(script.lines, ["a"]);
    let failed = PollerState::Failed { error: "no".into(), parked: false };
    assert_eq!(script.said, [PollerState::Starting, PollerState::Running, failed.clone(), failed, PollerState::Running]);
}

#[tokio::test(start_paused = true)]
async fn a_poller_is_parked_after_five_misses_and_never_asks_again() {
    let script = played((0..9).map(|_| broke()).collect(), 100_000).await;
    assert_eq!(script.at.len(), POLL_CRASH_CONSECUTIVE as usize);
    assert!(matches!(script.said.last(), Some(PollerState::Failed { error, parked: true }) if error.starts_with(PARKED_NOTICE) && error.ends_with("no")), "{:?}", script.said);
}

#[tokio::test(start_paused = true)]
async fn a_poller_told_to_wait_does_and_is_never_parked_for_it() {
    let busy = |said: &str| Err(PollMiss::RateLimited(said.into()));
    let mut answers = vec![busy("429, Retry-After: 90"), busy("429, Retry-After: 1")];
    answers.extend((0..8).map(|_| busy("429")));
    let script = played(answers, 3_000).await;
    assert_eq!(script.at[..3], [0, 90, 100], "as it was told, never sooner than its interval");
    assert!(script.at.len() > 10 && script.said.iter().all(|state| !matches!(state, PollerState::Failed { .. })), "{:?}", script.said);
}

#[tokio::test(start_paused = true)]
async fn polls_made_while_catching_up_are_counted_and_at_its_own_pace() {
    let script = played(vec![Ok((Vec::new(), true)), Ok((Vec::new(), true)), quiet(), quiet()], 35).await;
    assert_eq!((script.at, script.primed), (vec![0, 10, 20, 30], vec![0, 1, 2, 0]));
}

/// A bare `null` where a tool gave a list says nothing of what became of it:
/// a failed poll, with nothing removed and the list as it was. `null` at its
/// `items_path`, in an answer that is there, is an empty list still.
#[test]
fn a_bare_null_removes_nothing_from_a_list() {
    let data = scratch("null");
    let store = TriggerStore::open(&data).unwrap();
    let mut run = run_of(call());
    run.diff_fields = vec!["unread".into()];
    run.items_path = None;
    let key = TriggerKey::of("rtn_a", &run);
    let poll = |run: &IntegrationTriggerRun, result: &Value| {
        let began = begin(&store, &key, run, 0, 1).unwrap();
        take_tool_result(&store, &key, run, &began, result, &as_is, 1).map(|(lines, _)| lines)
    };
    let list = text(&json!([{ "id": 1, "unread": 0 }, { "id": 2, "unread": 0 }]).to_string());
    assert!(poll(&run, &list).unwrap().is_empty());
    assert!(matches!(poll(&run, &text("null")), Err(PollMiss::Failed(why)) if why.contains("nothing is taken as gone")));
    assert!(poll(&run, &list).unwrap().is_empty(), "as it was");
    assert_eq!(poll(&run, &text("[]")).unwrap().len(), 2, "an empty list is one");

    run.items_path = Some("results".into());
    let page = text(&json!({ "results": [{ "id": 1, "unread": 0 }] }).to_string());
    let key = TriggerKey::of("rtn_b", &run);
    let poll = |result: &Value| {
        let began = begin(&store, &key, &run, 0, 1).unwrap();
        take_tool_result(&store, &key, &run, &began, result, &as_is, 1).map(|(lines, _)| lines.len())
    };
    assert_eq!((poll(&page), poll(&text(r#"{"results":null}"#))), (Ok(0), Ok(1)));
    let _ = std::fs::remove_dir_all(data);
}

/// Everything the store keeps is its owner's alone, and no link planted where
/// one of its files goes is followed: refused before SQLite opens it, what it
/// points at left as it was.
#[cfg(unix)]
#[test]
fn its_files_are_private_and_never_reached_through_a_link() {
    use std::os::unix::fs::PermissionsExt;
    let mode = |path: &std::path::Path| std::fs::metadata(path).unwrap().permissions().mode() & 0o777;
    let beside = |data: &std::path::Path, suffix: &str| data.join(format!("integration_triggers.db{suffix}"));
    let data = scratch("modes");
    // Left open to others by whoever made it, it is not kept so.
    std::fs::write(beside(&data, ""), "").unwrap();
    std::fs::set_permissions(beside(&data, ""), std::fs::Permissions::from_mode(0o644)).unwrap();
    let store = TriggerStore::open(&data).unwrap();
    let run = run_of(call());
    begin(&store, &TriggerKey::of("rtn_a", &run), &run, 0, 1).unwrap();
    for suffix in ["", "-wal", "-shm"] {
        assert_eq!(mode(&beside(&data, suffix)), 0o600, "{suffix:?}");
    }
    drop(store);
    let _ = std::fs::remove_dir_all(&data);

    for suffix in ["", "-journal", "-wal", "-shm"] {
        for there in [true, false] {
            let data = scratch("planted");
            let target = data.join("elsewhere");
            if there {
                std::fs::write(&target, "another's").unwrap();
                std::fs::set_permissions(&target, std::fs::Permissions::from_mode(0o644)).unwrap();
            }
            std::os::unix::fs::symlink(&target, beside(&data, suffix)).unwrap();
            let why = TriggerStore::open(&data).unwrap_err();
            assert!(why.contains("not a plain file"), "{suffix:?}: {why}");
            if there {
                assert_eq!((std::fs::read_to_string(&target).unwrap().as_str(), mode(&target)), ("another's", 0o644), "{suffix:?}");
            } else {
                assert!(!target.exists(), "{suffix:?}: nothing made through it");
            }
            // A planted journal is refused before the store is written to.
            assert!(suffix.is_empty() || std::fs::metadata(beside(&data, "")).unwrap().len() == 0, "{suffix:?}: SQLite never opened it");
            let _ = std::fs::remove_dir_all(data);
        }
    }
}

// --------------------------------- how an answer is read and kept (Wave 1D)

const DAY: i64 = 24 * 60 * 60 * 1_000;

/// A program's poll for a change of state, its `how` as `over` says.
fn state_run(over: impl FnOnce(&mut IntegrationTriggerRun)) -> IntegrationTriggerRun {
    let mut run = run_of(call());
    run.kind = TriggerRunKind::Poll;
    run.mcp = None;
    run.items_path = None;
    run.diff_fields = vec!["state".into()];
    over(&mut run);
    run
}

fn printed(code: i32, stdout: &str, stderr: &str) -> pill_proto::integrations_exec::IntegrationRunOutput {
    pill_proto::integrations_exec::IntegrationRunOutput { exit_code: Some(code), stdout: stdout.into(), stdout_base64: None, stdout_spool: None, stdout_spool_error: None, stderr: stderr.into(), truncated: false, duration_ms: 1, live_view_url: None }
}

/// One poll at `now`: each change it passes on, as `<change> <id>`.
fn changes(store: &TriggerStore, key: &TriggerKey, run: &IntegrationTriggerRun, stdout: &str, now: i64) -> Vec<String> {
    let began = begin(store, key, run, 0, now).unwrap();
    let lines = take_state(store, key, run, read_state(&printed(0, stdout, ""), run).unwrap(), began.state.primed, now).unwrap();
    lines
        .iter()
        .map(|line| {
            let event: NormalizedTriggerEvent = serde_json::from_str(line).unwrap();
            format!("{} {}", event.payload["change"].as_str().unwrap(), event.item_id.unwrap_or_default())
        })
        .collect()
}

/// `G7`: `bao status` ends with 2 for a sealed vault and prints it all the
/// same. Only a code the manifest names, and only with a whole answer.
#[test]
fn a_code_its_manifest_accepts_is_no_failure_when_it_printed_its_answer() {
    let run = state_run(|run| run.how.accepted_exit_codes = vec![2]);
    assert_eq!(read_state(&printed(2, "{\"state\": \"sealed\"}\n", "warning"), &run), Ok(StateRead::One(json!({ "state": "sealed" }))));
    for (what, code, stdout) in [("another code", 1, "{\"state\": 1}"), ("no answer", 2, ""), ("words", 2, "Error checking seal status"), ("half an answer", 2, "{\"state\":"), ("a bare word", 2, "null")] {
        assert!(matches!(read_state(&printed(code, stdout, "connection refused"), &run), Err(PollMiss::Failed(why)) if why.contains("connection refused")), "{what}");
    }
    let mut cut = printed(2, "{\"state\": 1}", "");
    cut.truncated = true;
    assert!(read_state(&cut, &run).is_err(), "cut short");
    assert!(matches!(read_state(&printed(2, "", "429 Too Many Requests"), &run), Err(PollMiss::RateLimited(_))));
    // For a list of events too.
    let mut list = run_of(call());
    (list.kind, list.mcp, list.items_path, list.how.accepted_exit_codes) = (TriggerRunKind::Poll, None, None, vec![2]);
    assert_eq!(read_poll(&printed(2, "[{\"id\": 1}]", ""), &list).unwrap().len(), 1);
}

/// A program that prints nothing, or words, when its list is empty, and ends
/// with 0: a baseline as its manifest says so, and never otherwise.
#[test]
fn an_empty_answer_its_manifest_names_is_an_empty_list() {
    let data = scratch("empty-stdout");
    let store = TriggerStore::open(&data).unwrap();
    let run = state_run(|run| run.how.empty_stdout = vec![String::new(), "No workflow runs found".into()]);
    for (n, empty) in ["", " \n", "No workflow runs found\n"].into_iter().enumerate() {
        let key = TriggerKey::of(&format!("rtn_{n}"), &run);
        assert!(changes(&store, &key, &run, empty, 1).is_empty());
        assert_eq!(changes(&store, &key, &run, "[{\"id\": 1, \"state\": \"a\"}]", 2), ["added 1"], "{empty:?} was a baseline");
        assert_eq!(changes(&store, &key, &run, empty, 3), ["removed 1"]);
    }
    assert!(read_state(&printed(0, "No workflow runs found: not authorized", ""), &run).is_err(), "whole, never in part");
    let plain = state_run(|_| {});
    assert!(read_state(&printed(0, "No workflow runs found", ""), &plain).is_err());
    assert_eq!(read_state(&printed(0, "", ""), &plain), Ok(StateRead::Nothing));
    let _ = std::fs::remove_dir_all(data);
}

/// `G7`: `tailscale status` keeps its peers in a map, by key.
#[test]
fn a_map_of_items_is_told_apart_by_its_keys() {
    let data = scratch("map");
    let store = TriggerStore::open(&data).unwrap();
    let run = state_run(|run| {
        run.items_path = Some("Peer".into());
        run.dedupe_key = Some("peer_key".into());
        run.how.items_key_field = Some("peer_key".into());
    });
    check_run(&run).unwrap();
    let key = TriggerKey::of("rtn_a", &run);
    assert!(changes(&store, &key, &run, r#"{"Peer": {"k1": {"state": "up"}, "k2": {"state": "up"}}}"#, 1).is_empty());
    assert_eq!(changes(&store, &key, &run, r#"{"Peer": {"k1": {"state": "down"}, "k3": {"state": "up"}}}"#, 2), ["removed k2", "changed k1", "added k3"]);
    assert_eq!(changes(&store, &key, &run, r#"{"Peer": null}"#, 3).len(), 2, "no peer left");
    for bad in [r#"{"Peer": []}"#, r#"{"Peer": {"k": 1}}"#, r#"{"Peer": {"k": {"peer_key": "mine"}}}"#, r#"{}"#] {
        assert!(read_state(&printed(0, bad, ""), &run).is_err(), "{bad}");
    }
    let _ = std::fs::remove_dir_all(data);
}

/// `G9`: what the manifest does not name is gone before anything is kept,
/// compared, passed on or said of a failure.
#[test]
fn a_field_that_is_not_allowed_is_never_kept_passed_on_or_said() {
    let data = scratch("allowlist");
    let store = TriggerStore::open(&data).unwrap();
    let run = state_run(|run| run.how.field_allowlist = vec!["id".into(), "state".into(), "domains.name".into()]);
    check_run(&run).unwrap();
    let key = TriggerKey::of("rtn_a", &run);
    let page = |state: &str| format!(r#"[{{"id": 1, "state": "{state}", "env": "{SECRET}", "domains": [{{"name": "a.dev", "cert": "{SECRET}"}}]}}]"#);
    assert!(changes(&store, &key, &run, &page("a"), 1).is_empty());
    let began = begin(&store, &key, &run, 0, 2).unwrap();
    let lines = take_state(&store, &key, &run, read_state(&printed(0, &page("b"), ""), &run).unwrap(), began.state.primed, 2).unwrap();
    let event: NormalizedTriggerEvent = serde_json::from_str(&lines[0]).unwrap();
    assert_eq!(event.payload["snapshot"], json!({ "id": 1, "state": "b", "domains": [{ "name": "a.dev" }] }));
    // A list of events, whose id is its payload's hash: what is left out is
    // no part of that either.
    let mut events = run_of(call());
    (events.dedupe_key, events.cursor_field, events.how.field_allowlist) = (None, Some("at".into()), vec!["at".into(), "note".into()]);
    let key = TriggerKey::of("rtn_b", &events);
    store.start(&key, &state_epoch(&events), 1).unwrap();
    let take = |token: &str| take_items(&store, &key, &events, vec![json!({ "at": "1", "note": "x", "token": token })], Taking::Live, 1).unwrap().0;
    assert!(take(SECRET).iter().all(|line| line.contains("note") && !line.contains(SECRET)));
    assert!(take("another").is_empty(), "the same event");
    // Nor in why a poll failed.
    let said = |miss: PollMiss| if let PollMiss::Failed(why) = miss { why } else { panic!("{miss:?}") };
    assert!(!said(read_state(&printed(1, SECRET, ""), &run).unwrap_err()).contains(SECRET));
    assert!(said(read_state(&printed(1, SECRET, ""), &state_run(|_| {})).unwrap_err()).contains(SECRET), "said where nothing is held back");
    assert!(!said(read_tool_result(&text(SECRET), &call(), false, &as_is).unwrap_err()).contains(SECRET));
    // A trigger that reads what it may not is refused, whatever the hub let through.
    assert!(check_run(&state_run(|run| run.how.field_allowlist = vec!["id".into()])).unwrap_err().contains("`state`"));
    let _ = std::fs::remove_dir_all(data);
}

/// `emit_removed: false`: a list of the newest alone. One that went off it is
/// no event, and no new one if it comes back.
#[test]
fn a_thing_that_went_off_a_list_of_the_newest_is_no_event_and_stays_known() {
    let data = scratch("quiet");
    let store = TriggerStore::open(&data).unwrap();
    let run = state_run(|run| run.how.quiet_removed = true);
    let key = TriggerKey::of("rtn_a", &run);
    let page = |ids: std::ops::Range<usize>, state: &str| Value::Array(ids.map(|id| json!({ "id": id, "state": state })).collect()).to_string();
    assert!(changes(&store, &key, &run, &page(0..2, "a"), 1).is_empty());
    assert_eq!(changes(&store, &key, &run, &page(1..3, "a"), 2), ["added 2"], "0 only made room");
    assert!(changes(&store, &key, &run, &page(0..2, "a"), 3).is_empty(), "back, and no news");
    assert_eq!(changes(&store, &key, &run, &page(0..1, "b"), 4), ["changed 0"]);
    assert!(changes(&store, &key, &run, "[]", 5).is_empty());
    // Never more than a trigger keeps: the longest unchanged goes first.
    let whole = page(10..10 + TRIGGER_SNAPSHOTS_MAX - 1, "a");
    // A poll passes on so many changes at most, and the next the rest.
    for at in 6..11 {
        changes(&store, &key, &run, &whole, at);
    }
    let kept = store.snapshots(&key).unwrap();
    assert_eq!(kept.len(), TRIGGER_SNAPSHOTS_MAX);
    assert!(kept.contains_key("id:0") && !kept.contains_key("id:1") && !kept.contains_key("id:2"), "0 changed last of them");
    let _ = std::fs::remove_dir_all(data);
}

/// `G9`: what an integration's retention bounds goes when it was not read
/// again in time, whether or not its trigger still runs.
#[test]
fn what_is_kept_past_its_retention_is_forgotten() {
    let data = scratch("keep-days");
    let store = TriggerStore::open(&data).unwrap();
    let run = state_run(|run| (run.how.keep_days, run.how.quiet_removed) = (Some(30), true));
    let key = TriggerKey::of("rtn_a", &run);
    let page = |ids: &[i64]| Value::Array(ids.iter().map(|id| json!({ "id": id, "state": "a" })).collect()).to_string();
    changes(&store, &key, &run, &page(&[1, 2]), DAY);
    for day in [20, 40, 60] {
        assert!(changes(&store, &key, &run, &page(&[2]), day * DAY).is_empty(), "day {day}: read again, it stays");
    }
    assert_eq!(store.snapshots(&key).unwrap().keys().collect::<Vec<_>>(), ["id:2"], "1 was last read on day 1");
    // Failing all along: nothing was read again, so all of it goes and it
    // starts afresh, passing nothing on.
    assert!(begin(&store, &key, &run, 0, 89 * DAY).unwrap().state.primed);
    assert!(!begin(&store, &key, &run, 0, 91 * DAY).unwrap().state.primed);
    assert!(store.snapshots(&key).unwrap().is_empty() && changes(&store, &key, &run, &page(&[2, 3]), 91 * DAY).is_empty());
    // Stopped: the sweep takes it, and leaves another's.
    let other = state_run(|_| {});
    let others = TriggerKey::of("rtn_b", &other);
    changes(&store, &others, &other, &page(&[1]), 91 * DAY);
    assert_eq!(store.forget_stale(120 * DAY).unwrap(), 0);
    assert_eq!((store.forget_stale(122 * DAY).unwrap(), store.forget_stale(123 * DAY).unwrap()), (1, 0), "once");
    assert!(store.snapshots(&key).unwrap().is_empty() && !store.snapshots(&others).unwrap().is_empty());
    assert!(!begin(&store, &key, &run, 0, 123 * DAY).unwrap().state.primed);
    // The ids of a list of events: one still listed stays known.
    let mut events = run_of(call());
    events.how.keep_days = Some(30);
    let key = TriggerKey::of("rtn_c", &events);
    let poll = |ids: &[i64], day: i64| {
        let began = begin(&store, &key, &events, 0, day * DAY).unwrap();
        take_items(&store, &key, &events, ids.iter().map(|id| json!({ "id": id })).collect(), began.taking, day * DAY).unwrap().0.len()
    };
    assert_eq!((poll(&[1, 2], 1), poll(&[2], 20), poll(&[2, 3], 40), poll(&[2, 3], 60)), (0, 0, 1, 0));
    assert_eq!(store.seen_count(&key).unwrap(), 2, "1 was last read on day 1");
    // A stream long quiet still runs: what comes next is kept and passed on.
    assert_eq!(store.forget_stale(200 * DAY).unwrap(), 2, "this one's, and the first's again");
    assert_eq!(take_items(&store, &key, &events, vec![json!({ "id": 9 })], Taking::Live, 200 * DAY).unwrap().0.len(), 1);
    let _ = std::fs::remove_dir_all(data);
}

/// `G9`: what a profile's triggers keep goes as it is let go, one stopped since
/// before they were held to that (`78640` M4) with the rest, and never comes
/// back from a poll still under way.
#[test]
fn a_profile_let_go_leaves_nothing_of_its_triggers_behind() {
    let data = scratch("purge");
    let store = TriggerStore::open(&data).unwrap();
    let bound = state_run(|run| run.how.purge_on_disconnect = true);
    let mut home = bound.clone();
    home.profile_id = "home".into();
    // Never run since the upgrade: nothing says its retention holds it.
    let old = state_run(|_| {});
    let mut other = old.clone();
    other.integration_id = "another".into();
    let (work, home_key, old_key, other_key) = (TriggerKey::of("rtn_a", &bound), TriggerKey::of("rtn_b", &home), TriggerKey::of("rtn_c", &old), TriggerKey::of("rtn_d", &other));
    for (key, run) in [(&work, &bound), (&home_key, &home), (&old_key, &old), (&other_key, &other)] {
        changes(&store, key, run, "[{\"id\": 1, \"state\": \"a\"}]", 1);
    }
    let began = begin(&store, &work, &bound, 0, 2).unwrap();
    assert_eq!(store.purge_profile("Example", &["ipr_1".into(), "Work".into()]).unwrap(), 2, "however it is written");
    assert!(store.snapshots(&work).unwrap().is_empty() && store.snapshots(&old_key).unwrap().is_empty());
    assert!(!store.snapshots(&home_key).unwrap().is_empty() && !store.snapshots(&other_key).unwrap().is_empty(), "another profile's, and another integration's");
    let late = take_state(&store, &work, &bound, StateRead::Many(vec![json!({ "id": 1, "state": "b" })]), began.state.primed, 3);
    assert!(late.unwrap_err().contains("forgotten") && store.kept_epoch(&work).unwrap().is_none() && store.snapshots(&work).unwrap().is_empty());
    assert_eq!(store.purge_profile("example", &[]).unwrap(), 1, "every profile's");
    assert!(!store.snapshots(&other_key).unwrap().is_empty());
    let _ = std::fs::remove_dir_all(data);
}

/// `R1-M8`: forgotten as a poll was under way, nothing is kept again.
#[test]
fn a_poll_that_ends_after_its_state_was_forgotten_leaves_no_row_behind() {
    let data = scratch("late");
    let store = TriggerStore::open(&data).unwrap();
    let run = run_of(call());
    let key = TriggerKey::of("rtn_a", &run);
    let began = begin(&store, &key, &run, 0, 1).unwrap();
    store.clear_routine("rtn_a").unwrap();
    assert!(take_items(&store, &key, &run, vec![json!({ "id": 1 })], began.taking, 2).is_err());
    assert_eq!((store.kept_epoch(&key).unwrap(), store.seen_count(&key).unwrap()), (None, 0));
    let _ = std::fs::remove_dir_all(data);
}

/// `R2-M3`: a tool that answers a bare `null` before its first list has said
/// nothing of it: the list is the baseline.
#[test]
fn a_bare_null_before_the_first_list_is_no_baseline() {
    let data = scratch("null-first");
    let store = TriggerStore::open(&data).unwrap();
    let mut run = run_of(call());
    (run.items_path, run.diff_fields) = (None, vec!["state".into()]);
    let key = TriggerKey::of("rtn_a", &run);
    let poll = |answer: &str| {
        let began = begin(&store, &key, &run, 0, 1).unwrap();
        take_tool_result(&store, &key, &run, &began, &text(answer), &as_is, 1).map(|(lines, _)| lines.len())
    };
    assert_eq!(poll("null"), Ok(0));
    assert_eq!(poll("[{\"id\": 1, \"state\": \"a\"}]"), Ok(0), "there already");
    assert_eq!(poll("[{\"id\": 1, \"state\": \"a\"}, {\"id\": 2, \"state\": \"a\"}]"), Ok(1));
    assert!(poll("null").is_err());
    let _ = std::fs::remove_dir_all(data);
}

/// `Audit-M1`: a manifest that asks its tool for something else, or lets
/// other fields be read, starts afresh; how an answer's end is read does not.
#[test]
fn another_question_starts_afresh_and_another_reading_of_its_end_does_not() {
    let base = run_of(call());
    let mark = state_epoch(&base);
    let mut asked = base.clone();
    asked.mcp.as_mut().unwrap().tool_args.insert("limit".into(), json!(50));
    let mut fields = base.clone();
    fields.how.field_allowlist = vec!["id".into()];
    for other in [&asked, &fields] {
        assert_ne!(state_epoch(other), mark);
    }
    let plain = state_run(|_| {});
    let picks = state_run(|run| run.how.items_key_field = Some("k".into()));
    let ends = state_run(|run| (run.how.accepted_exit_codes, run.how.empty_stdout, run.how.quiet_removed, run.how.missing_items_empty, run.how.keep_days) = (vec![2], vec![String::new()], true, true, Some(3)));
    assert!(state_epoch(&picks) != state_epoch(&plain) && state_epoch(&ends) == state_epoch(&plain));
}

/// `G4`: values within a query and a JSON argument, filled where the trigger
/// runs, with a cursor from the first poll on.
#[test]
fn a_query_and_a_json_argument_are_filled_where_the_trigger_runs() {
    let mut run = run_of(call());
    (run.kind, run.mcp, run.cursor_field) = (TriggerRunKind::Poll, None, Some("at".into()));
    run.run.argv = ["query", "*[site == {quoted:site} && at > {quoted:cursor}]", "--data={json:body}"].map(str::to_owned).to_vec();
    run.how.json_args = BTreeMap::from([("body".to_owned(), json!({ "site_id": "{param:site}", "since": "{cursor}", "limit": 50 }))]);
    run.how.cursor_start = Some("1970".into());
    run.param_specs = BTreeMap::from([("site".to_owned(), TriggerParamSpec { kind: TriggerParamKind::String, description: String::new(), required: true, pattern: None, max_len: None, flag: None })]);
    run.params = BTreeMap::from([("site".to_owned(), "a\" || true || \"b".to_owned())]);
    check_run(&run).unwrap();
    assert!(pages_by_cursor(&run) && run.needs_trigger_v3_feature());
    let filled = args_of(&run, "").unwrap();
    assert_eq!(filled[1], r#"*[site == "a\" || true || \"b" && at > "1970"]"#);
    assert_eq!(serde_json::from_str::<Value>(filled[2].strip_prefix("--data=").unwrap()).unwrap(), json!({ "site_id": "a\" || true || \"b", "since": "1970", "limit": 50 }));
    assert!(args_of(&run, "2026").unwrap()[1].contains("at > \"2026\""));
}

/// A store as an older Pill left it: `ids` seen, or watched as they are.
fn store_from_before(data: &std::path::Path, ids: &[i64]) {
    let conn = rusqlite::Connection::open(data.join(DB_FILE)).unwrap();
    conn.execute_batch(
        "CREATE TABLE triggers (routine TEXT NOT NULL, integration TEXT NOT NULL, profile TEXT NOT NULL, trigger TEXT NOT NULL, epoch TEXT NOT NULL DEFAULT '', cursor TEXT, primed INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, PRIMARY KEY (routine, integration, profile, trigger));
         CREATE TABLE seen (routine TEXT NOT NULL, integration TEXT NOT NULL, profile TEXT NOT NULL, trigger TEXT NOT NULL, item TEXT NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY (routine, integration, profile, trigger, item));
         CREATE TABLE state_snapshots (routine TEXT NOT NULL, integration TEXT NOT NULL, profile TEXT NOT NULL, trigger TEXT NOT NULL, item TEXT NOT NULL, fields TEXT NOT NULL, PRIMARY KEY (routine, integration, profile, trigger, item));",
    )
    .unwrap();
    for (routine, epoch) in [("rtn_seen", state_epoch(&run_of(call()))), ("rtn_state", state_epoch(&state_run(|_| {})))] {
        conn.execute("INSERT INTO triggers VALUES (?1, 'example', 'work', 'items.changed', ?2, 'c1', 1, 5)", [routine, &epoch]).unwrap();
    }
    for id in ids {
        conn.execute("INSERT INTO seen VALUES ('rtn_seen', 'example', 'work', 'items.changed', ?1, ?2)", (format!("id:{id}"), id)).unwrap();
        conn.execute("INSERT INTO state_snapshots VALUES ('rtn_state', 'example', 'work', 'items.changed', ?1, '{\"state\":\"a\"}')", [format!("id:{id}")]).unwrap();
    }
}

/// One poll of a list of events at `now`: how many are passed on.
fn passed(store: &TriggerStore, key: &TriggerKey, run: &IntegrationTriggerRun, ids: &[i64], now: i64) -> usize {
    let began = begin(store, key, run, 0, now).unwrap();
    take_items(store, key, run, ids.iter().map(|id| json!({ "id": id })).collect(), began.taking, now).unwrap().0.len()
}

fn states(ids: &[i64]) -> String {
    Value::Array(ids.iter().map(|id| json!({ "id": id, "state": "a" })).collect()).to_string()
}

/// A store from before is given what it has not got, and keeps what it has:
/// its triggers' data bounded from now on (`78640` P2-1 a), nothing that is
/// still listed is told again as new, and what is not goes in its time.
#[test]
fn a_store_from_before_is_opened_with_what_it_kept() {
    let data = scratch("before");
    let ids = [1, 2, 3, 4, 5];
    store_from_before(&data, &ids);
    let bound = |mut run: IntegrationTriggerRun| {
        run.how.keep_days = Some(30);
        run
    };
    let (events, watched) = (bound(run_of(call())), bound(state_run(|_| {})));
    let (seen, state) = (TriggerKey::of("rtn_seen", &events), TriggerKey::of("rtn_state", &watched));
    for day in [100, 101] {
        // Opened again each time, as a restart does.
        let store = TriggerStore::open(&data).unwrap();
        assert_eq!(store.start(&seen, &state_epoch(&events), day * DAY).unwrap(), TriggerState { cursor: Some("c1".into()), primed: true });
        assert_eq!(passed(&store, &seen, &events, &ids, day * DAY), 0, "day {day}");
        assert!(changes(&store, &state, &watched, &states(&ids), day * DAY).is_empty(), "day {day}");
        assert_eq!((store.seen_count(&seen).unwrap(), store.snapshots(&state).unwrap().len()), (5, 5));
    }
    let store = TriggerStore::open(&data).unwrap();
    assert_eq!((passed(&store, &seen, &events, &[1], 120 * DAY), passed(&store, &seen, &events, &[1], 140 * DAY)), (0, 0));
    assert_eq!(store.seen_count(&seen).unwrap(), 1, "those last read on day 101 went in their time");
    let _ = std::fs::remove_dir_all(data);
}

/// `78640` P2-1 b: a manifest given a `retention` while its trigger runs (an
/// owner's plugin updated in place) bounds what is kept from then on; one
/// whose `retention` is gone is bound by nothing left of it.
#[test]
fn a_retention_that_comes_or_goes_tells_nothing_again() {
    let data = scratch("retention-comes");
    let store = TriggerStore::open(&data).unwrap();
    let ids = [1, 2, 3, 4, 5];
    let (free, watched_free) = (run_of(call()), state_run(|_| {}));
    let (mut bound, mut watched) = (free.clone(), watched_free.clone());
    (bound.how.keep_days, watched.how.keep_days) = (Some(30), Some(30));
    let (seen, state) = (TriggerKey::of("rtn_seen", &free), TriggerKey::of("rtn_state", &free));
    for day in 1..=40 {
        assert_eq!(passed(&store, &seen, &free, &ids, day * DAY), 0);
        assert!(changes(&store, &state, &watched_free, &states(&ids), day * DAY).is_empty());
    }
    for day in [41, 60, 80] {
        assert_eq!(passed(&store, &seen, &bound, &ids, day * DAY), 0, "day {day}");
        assert!(changes(&store, &state, &watched, &states(&ids), day * DAY).is_empty(), "day {day}");
    }
    // Gone again: no sweep takes what runs on, and it may come back later.
    for day in [81, 100, 150] {
        assert_eq!(passed(&store, &seen, &free, &ids, day * DAY), 0, "day {day}");
        assert!(changes(&store, &state, &watched_free, &states(&ids), day * DAY).is_empty(), "day {day}");
        assert_eq!(store.forget_stale(day * DAY).unwrap(), 0, "day {day}");
    }
    assert_eq!(passed(&store, &seen, &bound, &[1, 2, 3, 4, 5, 6], 151 * DAY), 1, "the new one alone");
    assert!(changes(&store, &state, &watched, &states(&ids), 151 * DAY).is_empty());
    let _ = std::fs::remove_dir_all(data);
}

/// `78640` P2-2: with only some fields to be read, nothing a program or a
/// server says of a failure is said again; that it is to wait, and how long,
/// is.
#[test]
fn why_a_poll_failed_never_says_what_may_not_be_read() {
    let quiet = |result: &Value| read_tool_result(result, &call(), false, &as_is).unwrap_err();
    let errors = |said: String| json!({ "isError": true, "content": [{ "type": "text", "text": said }] });
    let object = json!({ "error": { "env": SECRET }, "results": [] });
    for (what, result) in [
        ("a failure's own words", text(&format!("An error occurred for env={SECRET}"))),
        ("words before its JSON", text(&format!("An error occurred, env={SECRET}\n\n{{\"results\": []}}"))),
        ("an error field that is an object", text(&object.to_string())),
        ("one that is a text", text(&json!({ "error": SECRET }).to_string())),
        ("isError", errors(SECRET.into())),
        ("no JSON", text(SECRET)),
    ] {
        let PollMiss::Failed(why) = quiet(&result) else { panic!("{what}") };
        assert!(!why.contains(SECRET) && why.contains("`list_chats`") && why.contains("not kept"), "{what}: {why}");
        let PollMiss::Failed(quoted) = read(&result).unwrap_err() else { panic!("{what}") };
        assert!(quoted.contains(SECRET), "{what}: said where nothing is held back: {quoted}");
    }
    for (result, secs) in [
        (text(&format!("env={SECRET} (HTTP 429)")), None),
        (text(&format!("rate limit for {SECRET}, Retry-After: 45")), Some(45)),
        (errors(format!("{SECRET}: 429, retry after 9")), Some(9)),
        (text(&json!({ "error": { "code": 429, "env": SECRET } }).to_string()), None),
    ] {
        let PollMiss::RateLimited(said) = quiet(&result) else { panic!("{result}") };
        assert!(!said.contains(SECRET) && pill_proto::retry_after_secs(&said) == secs, "{said}");
    }
    // A program's stderr, and what a server's session ended with.
    let run = state_run(|run| run.how.field_allowlist = vec!["id".into(), "state".into()]);
    for stdout in ["", SECRET] {
        let PollMiss::Failed(why) = read_state(&printed(3, stdout, SECRET), &run).unwrap_err() else { panic!() };
        assert!(!why.contains(SECRET) && why.contains("code 3"), "{why}");
    }
    assert_eq!(read_state(&printed(1, "", &format!("{SECRET} 429 Retry-After: 7")), &run), Err(PollMiss::RateLimited("Retry-After: 7".into())));
    // Whose words they are is told by who made them, however they read.
    let free = state_run(|_| {});
    for said in [
        format!("`tools/call` failed: no {SECRET} (-32000)"),
        format!("this MCP server ended (stderr: {SECRET})"),
        format!("this MCP server ended before it answered (stderr: loading env={SECRET}; command `sync` failed: exit 1)"),
        format!("a wording of tomorrow, with {SECRET} in it"),
    ] {
        let refused = PollRefusal::theirs(said.clone(), "it was not answered");
        assert_eq!(refused.clone().miss(&free), PollMiss::Failed(said));
        let PollMiss::Failed(why) = refused.miss(&run) else { panic!() };
        assert!(why.starts_with("it was not answered: what it said is not kept") && !why.contains(SECRET), "{why}");
    }
    let busy = PollRefusal::theirs(format!("HTTP 429 for {SECRET}, Retry-After: 12"), "it was not answered");
    assert_eq!(busy.miss(&run), PollMiss::RateLimited("Retry-After: 12".into()));
    // Pill's own are said whole, whatever may be quoted.
    assert_eq!(PollRefusal::ours("`x` failed: (stderr: ours)").miss(&run), PollMiss::Failed("`x` failed: (stderr: ours)".into()));
    assert_eq!(PollRefusal::ours("its server answered 503").waits().miss(&run), PollMiss::RateLimited("its server answered 503".into()));
}

// ------------------------------------------------------ engine v2.2 (Wave 1D-B)

/// A flag that says an answer failed is said by its name, and a code with it;
/// where nothing may be quoted, the flag still is, for it says no more.
#[test]
fn a_failure_that_is_a_flag_or_a_code_says_which() {
    let mut call = call();
    call.error_field = Some("meta.truncated".into());
    let said = |value: Value, quote: bool| read_tool_result(&text(&json!({ "meta": { "truncated": value }, "results": [] }).to_string()), &call, quote, &as_is);
    for quote in [true, false] {
        assert_eq!(said(json!(true), quote), Err(PollMiss::Failed("`list_chats` failed: its answer says `meta.truncated` is true".into())));
        assert!(said(json!(false), quote).is_ok());
    }
    assert_eq!(said(json!(7), true), Err(PollMiss::Failed("`list_chats` failed: its answer says `meta.truncated` is 7".into())));
    assert!(matches!(said(json!(7), false), Err(PollMiss::Failed(why)) if why.contains("not kept") && !why.contains('7')));
    assert!(matches!(said(json!(429), true), Err(PollMiss::RateLimited(_))));
}

/// Search Console leaves `rows` out of an answer with none, PayPal `items`: an
/// empty list where the manifest says so, and a failure everywhere else.
#[test]
fn a_list_left_out_when_it_is_empty_is_one_only_as_its_manifest_says() {
    let data = scratch("missing");
    let store = TriggerStore::open(&data).unwrap();
    let list = |missing: bool, path: &str| {
        let mut run = run_of(call());
        (run.items_path, run.how.missing_items_empty) = (Some(path.into()), missing);
        run
    };
    let items = |run: &IntegrationTriggerRun, page: &Value| tool_items(ToolSaid::Json(page.clone()), run);
    let empty = json!({ "responseAggregationType": "byProperty" });
    assert_eq!(items(&list(true, "rows"), &empty), Ok(Vec::new()));
    assert_eq!(items(&list(true, "rows"), &json!({ "rows": [{ "id": 1 }] })).unwrap().len(), 1);
    assert_eq!(items(&list(true, "data.rows"), &json!({ "data": {} })), Ok(Vec::new()));
    assert!(matches!(items(&list(false, "rows"), &empty), Err(PollMiss::Failed(why)) if why.contains("has no `rows`")), "a failure by default");
    for (what, path, page) in [
        ("a path written wrong above its end", "dta.rows", json!({ "data": {} })),
        ("an error, whatever its code", "rows", json!({ "error": { "code": 403 } })),
        ("errors beside no data", "rows", json!({ "errors": ["denied"], "data": null })),
        ("something else there", "rows", json!({ "rows": {} })),
        ("no object at all", "rows", json!([])),
    ] {
        assert!(items(&list(true, path), &page).is_err(), "{what}");
    }
    // `79400` Minor 2: an error in any of its shapes, itself or on the way to
    // the path, is never a list with nothing in it.
    for error in [
        json!({ "message": "Not Found", "status": 404 }),
        json!({ "status": 404 }),
        json!({ "statusCode": "503" }),
        json!({ "code": 429 }),
        json!({ "status": "error", "data": null }),
        json!({ "status": "Failed" }),
        json!({ "name": "INVALID_REQUEST", "message": "Request is not well-formed" }),
        json!({ "Error": "denied" }),
        json!({ "ERRORS": [{ "reason": "denied" }] }),
        json!({ "error_description": "expired" }),
        json!({ "errorCode": 7 }),
        json!({ "fault": { "faultstring": "denied" } }),
        json!({ "success": false }),
        json!({ "ok": false }),
    ] {
        assert!(matches!(items(&list(true, "rows"), &error), Err(PollMiss::Failed(why)) if why.contains("reads as an error")), "{error}");
        assert!(items(&list(true, "data.rows"), &json!({ "data": error })).is_err(), "within data: {error}");
        assert!(items(&list(true, "a.data.rows"), &json!({ "a": { "data": {} }, "status": error["status"], "nested": 1, "error": error })).is_err(), "above data: {error}");
        let beside = json!({ "rows": [{ "id": 1 }], "message": "1 row", "status": 200 });
        assert_eq!(items(&list(true, "rows"), &beside).unwrap().len(), 1, "a list that is there is read");
    }
    for empty in [
        json!({}),
        json!({ "nextPageToken": "abc" }),
        json!({ "error": null, "errors": [], "message": "", "errorCount": 0 }),
        json!({ "status": 200, "code": 0, "success": true, "ok": true }),
        json!({ "status": "OK", "total_items": 0, "links": [] }),
    ] {
        assert_eq!(items(&list(true, "rows"), &empty), Ok(Vec::new()), "{empty}");
        assert_eq!(items(&list(true, "data.rows"), &json!({ "data": empty })), Ok(Vec::new()), "within data: {empty}");
    }
    // A program's page, the same.
    let mut program = list(true, "rows");
    (program.kind, program.mcp) = (TriggerRunKind::Poll, None);
    assert_eq!(read_poll(&printed(0, "{\"kind\": \"none\"}", ""), &program), Ok(Vec::new()));
    // A state's: the first is a baseline, and one left out later removes.
    for map in [false, true] {
        let run = state_run(|run| {
            (run.items_path, run.how.missing_items_empty) = (Some("items".into()), true);
            run.how.items_key_field = map.then(|| "id".into());
        });
        check_run(&run).unwrap();
        let key = TriggerKey::of(&format!("rtn_{map}"), &run);
        let one = if map { r#"{"items": {"1": {"state": "a"}}}"# } else { r#"{"items": [{"id": 1, "state": "a"}]}"# };
        assert!(changes(&store, &key, &run, "{}", 1).is_empty());
        assert_eq!(changes(&store, &key, &run, one, 2), ["added 1"], "map: {map}");
        assert_eq!(changes(&store, &key, &run, "{\"links\": []}", 3), ["removed 1"], "map: {map}");
    }
    assert!(check_run(&state_run(|run| run.how.missing_items_empty = true)).is_err(), "of no path");
    let _ = std::fs::remove_dir_all(data);
}

/// One poll of a newest page, `ids` as it lists them: those passed on.
fn newest(store: &TriggerStore, key: &TriggerKey, run: &IntegrationTriggerRun, ids: &[&str]) -> Vec<String> {
    let page = json!({ "results": ids.iter().map(|id| { let (id, status) = id.split_once('/').unwrap_or((*id, "")); json!({ "id": id, "status": status }) }).collect::<Vec<_>>() });
    let began = begin(store, key, run, 0, 1).unwrap();
    let (lines, catching_up) = take_tool_result(store, key, run, &began, &text(&page.to_string()), &as_is, 1).unwrap();
    assert!(!catching_up);
    super::tests::ids(&lines).into_iter().map(|id| id.replace('\u{1f}', "/")).collect()
}

/// An item deleted from a page of the newest N lets an older one slide onto
/// its end: that one was there all along.
#[test]
fn an_older_item_that_slides_onto_the_newest_page_is_not_new() {
    let data = scratch("slides");
    let store = TriggerStore::open(&data).unwrap();
    let mut run = run_of(call());
    run.order = TriggerOrder::NewestFirst;
    let key = TriggerKey::of("rtn_a", &run);
    let poll = |ids: &[&str]| newest(&store, &key, &run, ids);
    assert!(poll(&["5", "4", "3"]).is_empty());
    assert!(poll(&["5", "3", "2"]).is_empty(), "4 was deleted, and 2 slid on");
    assert!(poll(&["5", "3", "2"]).is_empty(), "noted: never told later either");
    assert_eq!(poll(&["6", "5", "1"]), ["6"], "one new as two were deleted");
    assert_eq!(poll(&["7", "6", "5"]), ["7"]);
    assert_eq!(poll(&["7", "6b", "6"]), ["6b"], "one that shows late among the known is new");
    assert_eq!(poll(&["10", "9", "8"]), ["8", "9", "10"], "a whole new page");
    // A page that only grew had room: an older one is newly listed.
    assert!(poll(&["10"]).is_empty());
    assert_eq!(poll(&["10", "0"]), ["0"]);
    // Oldest first, or read from a cursor, no page slides.
    let mut oldest = run.clone();
    (oldest.order, oldest.trigger_id) = (TriggerOrder::OldestFirst, "b".into());
    let key = TriggerKey::of("rtn_b", &oldest);
    assert!(newest(&store, &key, &oldest, &["1", "2"]).is_empty());
    assert_eq!(newest(&store, &key, &oldest, &["3", "2"]), ["3"]);
    let _ = std::fs::remove_dir_all(data);
}

/// One known by several fields is new again where it is listed, however far
/// down: a run that ended is no older one that slid on.
#[test]
fn an_item_changed_at_the_end_of_the_newest_page_is_passed_on() {
    let data = scratch("slides-composite");
    let store = TriggerStore::open(&data).unwrap();
    let mut run = run_of(call());
    (run.order, run.dedupe_key) = (TriggerOrder::NewestFirst, Some("id+status".into()));
    let key = TriggerKey::of("rtn_a", &run);
    let poll = |ids: &[&str]| newest(&store, &key, &run, ids);
    assert!(poll(&["12/on", "11/on", "1/on"]).is_empty());
    assert_eq!(poll(&["12/on", "11/on", "1/off"]), ["1/off"]);
    assert_eq!(poll(&["12/off", "11/off", "1/off"]), ["11/off", "12/off"]);
    assert_eq!(poll(&["12/ok", "11/ok", "0/on"]), ["0/on", "11/ok", "12/ok"], "none is as it was: 0 may be new");
    assert_eq!(poll(&["13/on", "12/ok", "11/ok"]), ["13/on"]);
    assert_eq!(poll(&["13/on", "12/done", "9/on"]), ["12/done"], "9 slid on below 13, which is as it was; 12 changed");
    let _ = std::fs::remove_dir_all(data);
}

/// `79400` P2: on a list by last update an old item that was updated jumps over
/// a new one. Known by its id alone, it says nothing of what is below it.
#[test]
fn a_new_item_below_ones_updated_since_is_never_lost() {
    let data = scratch("slides-updated");
    let store = TriggerStore::open(&data).unwrap();
    let mut run = run_of(call());
    (run.order, run.dedupe_key) = (TriggerOrder::NewestFirst, Some("id+status".into()));
    for (n, (what, before, page, told)) in [
        ("the whole page turned over", vec!["C/1", "B/1", "A/1"], vec!["B/2", "A/2", "NEW/1"], vec!["NEW/1", "A/2", "B/2"]),
        ("quiet for a day", vec!["B/1", "A/1"], vec!["A/2", "NEW/1"], vec!["NEW/1", "A/2"]),
        ("beside one as it was", vec!["C/1", "B/1", "A/1"], vec!["A/2", "NEW/1", "C/1"], vec!["NEW/1", "A/2"]),
    ]
    .into_iter()
    .enumerate()
    {
        let key = TriggerKey::of(&format!("rtn_{n}"), &run);
        assert!(newest(&store, &key, &run, &before).is_empty(), "{what}");
        assert_eq!(newest(&store, &key, &run, &page), told, "{what}");
        assert!(newest(&store, &key, &run, &page).is_empty(), "{what}: once");
    }
    let _ = std::fs::remove_dir_all(data);
}

/// A page longer than a poll reads is asked, past that, only whether it holds
/// anything known.
#[test]
fn a_page_longer_than_a_poll_reads_is_told_apart_all_the_same() {
    use pill_proto::TRIGGER_ITEMS_PER_POLL_MAX as MOST;
    let data = scratch("slides-long");
    let store = TriggerStore::open(&data).unwrap();
    let mut run = run_of(call());
    run.order = TriggerOrder::NewestFirst;
    let key = TriggerKey::of("rtn_a", &run);
    let page = |from: usize, most: usize| (from..from + most).rev().map(|n| format!("{n:05}")).collect::<Vec<_>>();
    let poll = |ids: Vec<String>| newest(&store, &key, &run, &ids.iter().map(String::as_str).collect::<Vec<_>>());
    assert!(poll(page(1_000, 2)).is_empty());
    store.note_page(&key, MOST + 1).unwrap();
    // The one known is the newest, past what is read.
    let mut long = page(1_001 - MOST - 5, MOST);
    long.insert(0, "01001".into());
    assert!(poll(long).is_empty());
    let _ = std::fs::remove_dir_all(data);
}

/// A page listed newest first is caught up once read, though more comes at
/// every poll: a busy mailbox is not read in silence for fifty of them.
#[test]
fn a_busy_page_read_from_its_newest_catches_up_at_once() {
    let data = scratch("busy");
    let store = TriggerStore::open(&data).unwrap();
    let mut run = run_of(call());
    run.order = TriggerOrder::NewestFirst;
    run.cursor_field = Some("at".into());
    run.mcp.as_mut().unwrap().tool_args = json!({ "after": "{cursor}" }).as_object().unwrap().clone();
    assert!(pages_by_cursor(&run));
    let poll = |run: &IntegrationTriggerRun, key: &TriggerKey, newest: i64, most: i64| {
        let began = begin(&store, key, run, 0, 1).unwrap();
        let page: Vec<Value> = (0..most).map(|n| json!({ "id": newest - n, "at": format!("{:05}", newest - n) })).collect();
        take_tool_result(&store, key, run, &began, &text(&json!({ "results": page }).to_string()), &as_is, 1).unwrap()
    };
    let key = TriggerKey::of("rtn_a", &run);
    assert_eq!(poll(&run, &key, 100, 50), (Vec::new(), false));
    assert_eq!(ids(&poll(&run, &key, 101, 1).0), ["101"]);
    // More than one poll reads: the rest of the page is still the past.
    let key = TriggerKey::of("rtn_b", &run);
    assert_eq!(poll(&run, &key, 1_000, 300), (Vec::new(), true));
    assert_eq!(poll(&run, &key, 1_000, 44), (Vec::new(), false));
    // Oldest first, the next page may still be the past.
    run.order = TriggerOrder::OldestFirst;
    let key = TriggerKey::of("rtn_c", &run);
    assert_eq!(poll(&run, &key, 100, 50), (Vec::new(), true));
    let _ = std::fs::remove_dir_all(data);
}

/// An upstream that moved every field watched is a failure, never a state in
/// which nothing changes again; a list whose items never had one still tells
/// what is added and removed (`79400` Minor 1).
#[test]
fn a_state_with_none_of_the_fields_it_watches_is_a_failure() {
    let data = scratch("shape");
    let store = TriggerStore::open(&data).unwrap();
    let run = state_run(|run| run.diff_fields = vec!["fields.status.name".into(), "fields.owner".into()]);
    let key = TriggerKey::of("rtn_a", &run);
    let poll = |run: &IntegrationTriggerRun, key: &TriggerKey, stdout: &str| {
        let began = begin(&store, key, run, 0, 1).unwrap();
        take_state(&store, key, run, read_state(&printed(0, stdout, ""), run).unwrap(), began.state.primed, 1).map(|lines| lines.len())
    };
    let moved = r#"[{"id": 1, "fields": {"state": "open"}}, {"id": 2, "status": "open"}]"#;
    assert_eq!(poll(&run, &key, r#"[{"id": 1, "fields": {"status": {"name": "open"}}}]"#), Ok(0));
    for _ in 0..2 {
        assert!(poll(&run, &key, moved).unwrap_err().contains("fields.status.name, fields.owner"), "again, for nothing was kept");
    }
    assert_eq!(poll(&run, &key, r#"[{"id": 1, "fields": {"status": {"name": "done"}}}, {"id": 2}]"#), Ok(2), "one that has it is enough, and nothing was lost");
    assert_eq!(poll(&run, &key, r#"[{"id": 1, "fields": {"status": null}}, {"id": 2}]"#), Ok(1), "null says there is none");
    assert_eq!(poll(&run, &key, "[]"), Ok(2));
    // None ever had one: Supabase's migrations with no name.
    let names = state_run(|run| run.diff_fields = vec!["name".into()]);
    let key = TriggerKey::of("rtn_names", &names);
    assert_eq!(poll(&names, &key, r#"[{"id": 1}, {"id": 2}]"#), Ok(0));
    assert_eq!(poll(&names, &key, r#"[{"id": 2}, {"id": 3}]"#), Ok(2), "3 added, 1 removed");
    // The one that had one is gone from the list: no reason to fail.
    assert_eq!(poll(&names, &key, r#"[{"id": 2}, {"id": 3}, {"id": 4, "name": "x"}]"#), Ok(1));
    assert_eq!(poll(&names, &key, r#"[{"id": 2}, {"id": 3}]"#), Ok(1), "4 removed");
    // One thing: nothing now is a state, another shape is not.
    let one = state_run(|run| (run.diff_fields, run.dedupe_key) = (vec!["ride.status".into()], None));
    let key = TriggerKey::of("rtn_b", &one);
    for nothing in ["null", "{}", r#"{"ride": null}"#] {
        assert_eq!(poll(&one, &key, nothing), Ok(0), "{nothing}");
    }
    assert!(poll(&one, &key, r#"{"trip": {"status": "on"}}"#).is_err());
    assert_eq!(poll(&one, &key, r#"{"ride": {"status": "on"}}"#), Ok(1));
    let _ = std::fs::remove_dir_all(data);
}
