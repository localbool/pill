//! What a thread is served of a tool's schema keeps what the record checks:
//! the hub's compaction (`tools::compact_schema`) drops no ceiling a caller
//! must keep to.
//!
//! Run with `cargo test -p pill-hub --test tools served_schemas::`.

use pill_hub::tools::offered;
use pill_proto::command::JOB_COMMAND_MOST;

/// B116: the `job_start` a thread is served says the record's ceiling on a
/// command as `maxLength`, and in its words, as `JobStart`'s schema does.
#[test]
fn served_job_start_keeps_the_commands_ceiling() {
    let (tool, _) = offered(None).into_iter().find(|(tool, _)| tool.name == "job_start").expect("job_start is offered to threads");
    let command = &tool.input["properties"]["command"];
    assert_eq!(command["type"], "string", "{command}");
    assert_eq!(command["maxLength"], serde_json::json!(JOB_COMMAND_MOST), "{command}");
    let words = command["description"].as_str().expect("a description");
    let ceiling = JOB_COMMAND_MOST.to_string();
    let (thousands, rest) = ceiling.split_at(ceiling.len() - 3);
    assert!(words.contains(&format!("{thousands},{rest} characters")), "{words}");
}
