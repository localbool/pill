//! Sessions an earlier version of a harness kept in files, which its
//! commands no longer list ([`StoredSessions`]): a file for each session, a
//! folder of message files for each session and a folder of part files for
//! each message. They are read beside what the commands list, as one
//! document each, and never written or continued.

use std::path::{Path, PathBuf};

use pill_proto::wire::StoredSessions;
use serde_json::{Value, json};

use super::expand;
use crate::past;

/// Every session file the settings name, with its id, in the order of their
/// paths.
pub(super) fn session_files(stored: &StoredSessions) -> Vec<(String, PathBuf)> {
    let parts: Vec<&str> = stored.sessions.split('/').filter(|part| !part.is_empty()).collect();
    let mut found = Vec::new();
    walk(&expand(&stored.folder), &parts, String::new(), &mut found);
    found.sort_by(|a, b| a.1.cmp(&b.1));
    found
}

/// The file of the session `id`, when there is one.
pub(super) fn find(stored: &StoredSessions, id: &str) -> Option<PathBuf> {
    if !plain(id) {
        return None;
    }
    session_files(stored).into_iter().find(|(found, _)| found == id).map(|(_, path)| path)
}

fn walk(dir: &Path, parts: &[&str], id: String, found: &mut Vec<(String, PathBuf)>) {
    let Some((part, rest)) = parts.split_first() else {
        return;
    };
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str().filter(|name| !name.starts_with('.')) else {
            continue;
        };
        let Some(named) = past::name_fits(part, name) else {
            continue;
        };
        let id = if named.is_empty() { id.clone() } else { named };
        let path = entry.path();
        if rest.is_empty() {
            if !id.is_empty() && path.is_file() {
                found.push((id, path));
            }
        } else if path.is_dir() {
            walk(&path, rest, id, found);
        }
    }
}

/// An id that names a folder under the stored folder and nothing else.
fn plain(id: &str) -> bool {
    !id.is_empty() && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// The JSON files in a folder, in the order of their names. A file that is
/// not JSON is left out.
fn files_in(dir: &Path) -> Vec<Value> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut paths: Vec<PathBuf> = entries.flatten().map(|entry| entry.path()).filter(|path| path.extension().is_some_and(|ext| ext == "json") && path.is_file()).collect();
    paths.sort();
    paths.iter().filter_map(|path| std::fs::read(path).ok()).filter_map(|bytes| serde_json::from_slice(&bytes).ok()).collect()
}

/// A folder under the stored folder, named by a template with `{id}`.
fn folder_of(stored: &StoredSessions, template: &str, id: &str) -> Option<PathBuf> {
    plain(id).then(|| expand(&stored.folder).join(template.replace("{id}", id)))
}

/// The session in `path` as one document: `{"info": <session>, "messages":
/// [{"info": <message>, "parts": [...]}, ...]}`.
pub(super) fn document(stored: &StoredSessions, id: &str, path: &Path) -> anyhow::Result<Value> {
    let info: Value = serde_json::from_slice(&std::fs::read(path).map_err(|err| anyhow::anyhow!("{}: {err}", path.display()))?)
        .map_err(|err| anyhow::anyhow!("{}: {err}", path.display()))?;
    let messages: Vec<Value> = folder_of(stored, &stored.messages, id)
        .map(|dir| files_in(&dir))
        .unwrap_or_default()
        .into_iter()
        .map(|message| {
            let parts = message
                .pointer(&stored.message_id_at)
                .and_then(Value::as_str)
                .and_then(|message| folder_of(stored, &stored.parts, message))
                .map(|dir| files_in(&dir))
                .unwrap_or_default();
            json!({ "info": message, "parts": parts })
        })
        .collect();
    Ok(json!({ "info": info, "messages": messages }))
}

/// What a session's own file says of it: its file read once.
pub(super) fn info(path: &Path) -> Option<Value> {
    serde_json::from_slice(&std::fs::read(path).ok()?).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(path: &Path, value: Value) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, value.to_string()).unwrap();
    }

    #[test]
    fn a_stored_session_reads_as_one_document_of_its_messages_and_their_parts_in_order() {
        let dir = std::env::temp_dir().join(format!("pill-stored-{}", uuid::Uuid::new_v4()));
        let stored = StoredSessions {
            folder: dir.to_string_lossy().into_owned(),
            sessions: "session/*/{id}.json".into(),
            messages: "message/{id}".into(),
            parts: "part/{id}".into(),
            message_id_at: "/id".into(),
            ..StoredSessions::default()
        };
        write(&dir.join("session/proj1/ses_1.json"), json!({ "id": "ses_1", "title": "One" }));
        write(&dir.join("session/proj2/ses_2.json"), json!({ "id": "ses_2" }));
        std::fs::write(dir.join("session/proj1/.DS_Store"), "x").unwrap();
        write(&dir.join("message/ses_1/msg_b.json"), json!({ "id": "msg_b", "role": "assistant" }));
        write(&dir.join("message/ses_1/msg_a.json"), json!({ "id": "msg_a", "role": "user" }));
        write(&dir.join("part/msg_a/prt_1.json"), json!({ "type": "text", "text": "hi" }));
        write(&dir.join("part/msg_b/prt_2.json"), json!({ "type": "text", "text": "there" }));
        write(&dir.join("part/msg_b/prt_1.json"), json!({ "type": "reasoning", "text": "hm" }));
        // A message that names a folder outside: read with no parts.
        write(&dir.join("message/ses_1/msg_c.json"), json!({ "id": "../../x", "role": "user" }));

        let files = session_files(&stored);
        assert_eq!(files.iter().map(|(id, _)| id.as_str()).collect::<Vec<_>>(), ["ses_1", "ses_2"]);
        assert_eq!(find(&stored, "ses_2").as_deref(), Some(dir.join("session/proj2/ses_2.json").as_path()));
        assert_eq!(find(&stored, "ses_3"), None);
        assert_eq!(find(&stored, "../ses_1"), None);

        let document = document(&stored, "ses_1", &files[0].1).unwrap();
        assert_eq!(document["info"]["title"], "One");
        let messages = document["messages"].as_array().unwrap();
        assert_eq!(messages.iter().map(|m| m["info"]["id"].as_str().unwrap()).collect::<Vec<_>>(), ["msg_a", "msg_b", "../../x"]);
        assert_eq!(messages[1]["parts"].as_array().unwrap().iter().map(|p| p["type"].as_str().unwrap()).collect::<Vec<_>>(), ["reasoning", "text"]);
        assert_eq!(messages[2]["parts"], json!([]));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
