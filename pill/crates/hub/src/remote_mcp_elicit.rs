//! A hosted MCP server's form elicitation, answered by the owner in Inbox.
//!
//! A `remote_mcp` server may stop a tool call to ask its client something
//! (`elicitation/create`, MCP 2025-11-25): a confirmation before it sends a
//! mail, shares a file or deletes an event, and perhaps a short form.
//! Google Workspace's `/mcp/v1` servers offer their sending, sharing and
//! deleting tools only to a client that says it can answer one.
//!
//! The hub answers every such request itself, never the harness and never
//! on the harness's word:
//!
//! - It says it can, in form mode alone, as a session opens
//!   ([`with_elicitation`]): whatever the harness said of elicitation is
//!   replaced, so a server never sends one to a harness that would answer
//!   it unasked.
//! - The request is read strictly ([`read_request`]): form mode only (never
//!   `url`, which would send the owner's browser elsewhere), a message of at
//!   most [`MESSAGE_MOST`] characters, at most [`FIELDS_MOST`] fields, each
//!   a string, a number, a boolean, or a pick from at most
//!   [`OPTIONS_MOST`] options. Anything else is declined unasked. The
//!   message and every word of the form are scrubbed of the sign-in's own
//!   secrets first.
//! - The owner is asked in Inbox, on the asking thread ([`raise_of`]): one
//!   approval ([`APPROVE`]) with the server's message whole, and, shown once
//!   it is approved, one part per field. The ask is addressed to the member
//!   (`to`), so it is theirs alone: never a Hive's or a parent thread's to
//!   answer, on a project's thread or a helper alike. Nor the owner's
//!   assistant's for them, whose own call it may be: the record refuses it,
//!   and an answer kept from before it did is no yes here ([`own`]).
//! - What is sent back ([`reply_of`], [`response`]): `accept` with the
//!   fields' values, held to their types, only once the approval is a yes;
//!   `decline` for a no, or for an answer that does not fit its field; and
//!   `cancel` where nobody answered in time or the ask was withdrawn.
//!
//! A server of 2026-07-28 sends no request of its own: it answers a call
//! with what it asks (`resultType: "input_required"`, [`read_asked`]), and
//! the hub sends the call again with the owner's answers ([`answering`]).
//! Each form in it is read, asked and answered by the same rules. Anything
//! else it asks for (a model's words, the harness's folders) has the call
//! refused, with nobody asked anything.

use pill_proto::command::AskRaise;
use pill_proto::{AnswerValue, Ask, AskState, ChoiceOption, MemberId, NewPart, PartAnswer, PartSpec, ThreadId};
use serde_json::{json, Map, Value};

use crate::remote_mcp::scrub_text;

/// The request a server asks its client something by.
pub const METHOD: &str = "elicitation/create";
/// The approval part every elicitation ask opens with.
pub const APPROVE: &str = pill_proto::ask::REMOTE_MCP_ELICIT_PART;
/// The most fields one form may ask for.
pub const FIELDS_MOST: usize = 16;
/// The most options one field may offer.
pub const OPTIONS_MOST: usize = 32;
/// The most characters of a server's message the owner is shown.
pub const MESSAGE_MOST: usize = 2000;
/// The most characters of a field's title, an option's label or value.
pub const WORDS_MOST: usize = 200;
/// The longest an ask's title and its approval's action are.
const TITLE_MOST: usize = 80;
/// The most a 2026-07-28 server may ask for at once.
pub const ASKED_MOST: usize = 8;
/// The most bytes of its own state it may have the hub carry back to it.
pub const STATE_MOST: usize = 16 * 1024;
/// The methods whose answer may ask for something first.
const ASKING: [&str; 3] = ["tools/call", "prompts/get", "resources/read"];

/// What one field takes.
#[derive(Clone, Debug, PartialEq)]
pub enum FieldKind {
    /// Words, at least `least` characters and at most `most` when the
    /// server's schema says so (`maxLength`); with none, of any length.
    Text { least: usize, most: Option<usize> },
    /// A number, a whole one where `integer`, within its bounds.
    Number { integer: bool, minimum: Option<f64>, maximum: Option<f64> },
    Boolean,
    /// One of these (value, label).
    One(Vec<(String, String)>),
    /// Any of these (value, label), at least `least` and at most `most`.
    Many { options: Vec<(String, String)>, least: usize, most: usize },
    /// The only value there is to give (an `enum` of one).
    Fixed(String),
}

/// One field of a server's form.
#[derive(Clone, Debug, PartialEq)]
pub struct Field {
    /// Its name in the server's schema: the key its value is sent under.
    pub name: String,
    /// Its title, or its name.
    pub title: String,
    pub kind: FieldKind,
    pub required: bool,
}

/// A server's elicitation, read ([`read_request`]).
#[derive(Clone, Debug, PartialEq)]
pub struct Form {
    pub message: String,
    pub fields: Vec<Field>,
}

/// What the server is told.
#[derive(Clone, Debug, PartialEq)]
pub enum Reply {
    Accept(Map<String, Value>),
    Decline,
    Cancel,
}

/// An `initialize` with the hub's own elicitation capability: form mode
/// alone, whatever the harness said ([`self`]). Anything else is as it was.
pub fn with_elicitation(message: &Value) -> Value {
    let mut message = message.clone();
    if message.get("method").and_then(Value::as_str) != Some("initialize") {
        return message;
    }
    let Some(params) = message.as_object_mut().map(|object| object.entry("params").or_insert_with(|| json!({}))) else { return message };
    let Some(params) = params.as_object_mut() else { return message };
    let capabilities = params.entry("capabilities").or_insert_with(|| json!({}));
    if !capabilities.is_object() {
        *capabilities = json!({});
    }
    if let Some(capabilities) = capabilities.as_object_mut() {
        capabilities.insert("elicitation".to_owned(), json!({ "form": {} }));
    }
    message
}

/// Whether a server's message is an elicitation request the hub answers:
/// [`METHOD`] with an id.
pub fn is_request(message: &Value) -> bool {
    message.get("method").and_then(Value::as_str) == Some(METHOD) && message.get("id").is_some_and(|id| !id.is_null())
}

fn words(value: Option<&Value>, most: usize, secrets: &[String]) -> Option<String> {
    let text = value?.as_str()?.trim();
    if text.is_empty() {
        return None;
    }
    let scrubbed = scrub_text(text, secrets);
    let cleaned: String = scrubbed.chars().filter(|c| !c.is_control() || *c == '\n').take(most).collect();
    Some(cleaned)
}

fn plain(value: Option<&Value>, secrets: &[String]) -> Option<String> {
    words(value, WORDS_MOST, secrets).map(|text| text.replace('\n', " "))
}

/// The options a field offers: an `enum` (with `enumNames` as labels, the
/// older form) or a `oneOf`/`anyOf` of `{const, title}`.
fn options_of(schema: &Value, secrets: &[String]) -> Result<Option<Vec<(String, String)>>, String> {
    let listed: Vec<(String, String)> = if let Some(values) = schema.get("enum").and_then(Value::as_array) {
        let names = schema.get("enumNames").and_then(Value::as_array);
        values
            .iter()
            .enumerate()
            .map(|(at, value)| {
                let value = value.as_str().filter(|value| !value.is_empty() && value.chars().count() <= WORDS_MOST).ok_or("an option is not a short string")?;
                let label = names.and_then(|names| plain(names.get(at), secrets)).unwrap_or_else(|| value.to_owned());
                Ok((value.to_owned(), label))
            })
            .collect::<Result<_, String>>()?
    } else if let Some(choices) = schema.get("oneOf").or_else(|| schema.get("anyOf")).and_then(Value::as_array) {
        choices
            .iter()
            .map(|choice| {
                let value = choice.get("const").and_then(Value::as_str).filter(|value| !value.is_empty() && value.chars().count() <= WORDS_MOST).ok_or("an option has no short `const`")?;
                let label = plain(choice.get("title"), secrets).unwrap_or_else(|| value.to_owned());
                Ok((value.to_owned(), label))
            })
            .collect::<Result<_, String>>()?
    } else {
        return Ok(None);
    };
    if listed.is_empty() || listed.len() > OPTIONS_MOST {
        return Err(format!("a field offers no option or more than {OPTIONS_MOST}"));
    }
    let mut seen: Vec<&str> = listed.iter().map(|(value, _)| value.as_str()).collect();
    seen.sort_unstable();
    seen.dedup();
    if seen.len() != listed.len() {
        return Err("a field offers one option twice".into());
    }
    Ok(Some(listed))
}

fn count(schema: &Value, key: &str) -> Option<usize> {
    schema.get(key).and_then(Value::as_u64).map(|n| usize::try_from(n).unwrap_or(usize::MAX))
}

fn field_kind(schema: &Value, secrets: &[String]) -> Result<FieldKind, String> {
    match schema.get("type").and_then(Value::as_str) {
        Some("string") => match options_of(schema, secrets)? {
            Some(options) if options.len() == 1 => Ok(FieldKind::Fixed(options[0].0.clone())),
            Some(options) => Ok(FieldKind::One(options)),
            None => {
                let most = count(schema, "maxLength");
                let least = count(schema, "minLength").unwrap_or(0);
                if most.is_some_and(|most| least > most) {
                    return Err("a field's minLength is past its maxLength".into());
                }
                Ok(FieldKind::Text { least, most })
            }
        },
        Some(kind @ ("number" | "integer")) => Ok(FieldKind::Number { integer: kind == "integer", minimum: schema.get("minimum").and_then(Value::as_f64), maximum: schema.get("maximum").and_then(Value::as_f64) }),
        Some("boolean") => Ok(FieldKind::Boolean),
        Some("array") => {
            let items = schema.get("items").ok_or("a list field names no items")?;
            let options = options_of(items, secrets)?.ok_or("a list field's items offer no options")?;
            let most = count(schema, "maxItems").unwrap_or(options.len()).min(options.len());
            let least = count(schema, "minItems").unwrap_or(0);
            if least > most {
                return Err("a list field's minItems is past its maxItems".into());
            }
            Ok(FieldKind::Many { options, least, most })
        }
        _ => Err("a field is not a string, number, integer, boolean or list of options".into()),
    }
}

/// A server's `elicitation/create` request, read strictly ([`self`]):
/// `secrets` (the sign-in's) are scrubbed from every word kept. An error
/// says why it is declined unasked.
pub fn read_request(request: &Value, secrets: &[String]) -> Result<Form, String> {
    if !is_request(request) {
        return Err("not an elicitation request".into());
    }
    read_params(request.get("params"), secrets)
}

/// [`read_request`] of an elicitation's `params` alone.
pub fn read_params(params: Option<&Value>, secrets: &[String]) -> Result<Form, String> {
    let params = params.and_then(Value::as_object).ok_or("an elicitation names no params")?;
    match params.get("mode").and_then(Value::as_str) {
        None | Some("form") => {}
        Some(_) => return Err("only form elicitation is answered".into()),
    }
    let message = words(params.get("message"), MESSAGE_MOST, secrets).ok_or("an elicitation says no message")?;
    let schema = params.get("requestedSchema").cloned().unwrap_or_else(|| json!({ "type": "object", "properties": {} }));
    if schema.get("type").and_then(Value::as_str) != Some("object") {
        return Err("an elicitation's schema is not an object".into());
    }
    let properties = match schema.get("properties") {
        None => Map::new(),
        Some(Value::Object(properties)) => properties.clone(),
        Some(_) => return Err("an elicitation's properties are not an object".into()),
    };
    if properties.len() > FIELDS_MOST {
        return Err(format!("an elicitation asks for more than {FIELDS_MOST} fields"));
    }
    let required: Vec<&str> = schema.get("required").and_then(Value::as_array).map(|names| names.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
    let mut fields = Vec::with_capacity(properties.len());
    for (name, field) in &properties {
        if name.is_empty() || name.chars().count() > WORDS_MOST || name.chars().any(char::is_control) {
            return Err("a field's name is empty, long or holds a control character".into());
        }
        let kind = field_kind(field, secrets)?;
        let title = plain(field.get("title"), secrets).or_else(|| plain(field.get("description"), secrets)).unwrap_or_else(|| scrub_text(name, secrets));
        fields.push(Field { name: name.clone(), title, kind, required: required.contains(&name.as_str()) });
    }
    Ok(Form { message, fields })
}

fn first_line(text: &str, most: usize) -> String {
    let line = text.lines().map(str::trim).find(|line| !line.is_empty()).unwrap_or_default();
    if line.chars().count() <= most {
        return line.to_owned();
    }
    let mut cut: String = line.chars().take(most.saturating_sub(1)).collect();
    cut.push('\u{2026}');
    cut
}

/// A field's part's id in the ask: its place, so a server's name never
/// meets the ask's own ids.
pub fn field_part(index: usize) -> String {
    format!("f{}", index + 1)
}

fn choices(options: &[(String, String)], title: &str) -> Vec<ChoiceOption> {
    options.iter().enumerate().map(|(at, (_, label))| ChoiceOption { id: format!("o{}", at + 1), label: label.clone(), consequence: format!("{title}: {label}"), blocks: Vec::new() }).collect()
}

/// The owner's ask for a server's elicitation on `thread` ([`self`]),
/// addressed to the member `to` who answers it: `server` names where it
/// acts, as the owner reads it. The fields are asked only once the
/// approval is a yes.
pub fn raise_of(thread: &ThreadId, form: &Form, server: &str, to: &MemberId) -> AskRaise {
    let line = first_line(&form.message, TITLE_MOST);
    let title = if line.is_empty() { format!("{server} asks before it goes on") } else { line.clone() };
    let mut parts = vec![NewPart {
        id: Some(APPROVE.to_owned()),
        spec: PartSpec::Approve {
            action: if line.is_empty() { "Let it go on".to_owned() } else { line },
            does: form.message.clone(),
            place: server.to_owned(),
            undo: "Not from Pill once approved: answer No to stop it".to_owned(),
        },
        required: true,
        recommended: None,
        on: None,
        blocks: Vec::new(),
        when: None,
    }];
    let shown = pill_proto::When::Equals { part: APPROVE.to_owned(), value: "yes".to_owned() };
    for (index, field) in form.fields.iter().enumerate() {
        let spec = match &field.kind {
            FieldKind::Fixed(_) => continue,
            FieldKind::Text { .. } => PartSpec::Text { question: field.title.clone(), multiline: false, initial: String::new(), placeholder: String::new() },
            FieldKind::Number { integer, .. } => PartSpec::Text { question: format!("{} ({})", field.title, if *integer { "a whole number" } else { "a number" }), multiline: false, initial: String::new(), placeholder: String::new() },
            FieldKind::Boolean => PartSpec::Choice { question: field.title.clone(), options: choices(&[("true".into(), "Yes".into()), ("false".into(), "No".into())], &field.title), several: false },
            FieldKind::One(options) => PartSpec::Choice { question: field.title.clone(), options: choices(options, &field.title), several: false },
            FieldKind::Many { options, .. } if options.len() == 1 => PartSpec::Choice { question: field.title.clone(), options: choices(&[(options[0].0.clone(), options[0].1.clone()), (String::new(), "None".into())], &field.title), several: false },
            FieldKind::Many { options, .. } => PartSpec::Choice { question: field.title.clone(), options: choices(options, &field.title), several: true },
        };
        parts.push(NewPart { id: Some(field_part(index)), spec, required: field.required, recommended: None, on: None, blocks: Vec::new(), when: Some(shown.clone()) });
    }
    let together = parts.len() > 1;
    AskRaise {
        deliverables: Vec::new(),
        retention_sources: Default::default(),
        kept_media: Vec::new(),
        project: None,
        id: None,
        item: None,
        thread: Some(thread.clone()),
        // The member's alone: addressed to them, it reaches Inbox even from
        // a thread under a Hive or a parent, and only they answer it.
        to: Some(to.clone()),
        title,
        attachments: Vec::new(),
        // The turn's tool call waits by itself; the ask is withdrawn as its
        // wait ends, so it never holds up a later one.
        blocking: false,
        gate: None,
        gates: Vec::new(),
        parts,
        together,
        brief: Default::default(),
        blocks: Vec::new(),
    }
}

/// Whether an answer on an elicitation's ask is the word of the member it is
/// addressed to, and still stands: never one a Hive or the owner's
/// assistant gave for them, another member's, one that says nobody gave it,
/// nor one that lapsed.
fn own(row: &Ask, answer: &PartAnswer) -> bool {
    answer.lapsed.is_none() && pill_record::ask_answer_members_own(answer).is_some_and(|by| row.to.as_ref().is_none_or(|to| by == to))
}

/// Whether the owner said yes to an elicitation's ask ([`APPROVE`])
/// themselves ([`own`]). An `always` is a yes to this one alone: the record
/// keeps it as a yes, and one kept as `always` reads the same.
pub fn approved(row: &Ask) -> bool {
    row.state == AskState::Answered && answer_of(row, APPROVE).is_some_and(|answer| matches!(answer.value, AnswerValue::Yes | AnswerValue::Always { .. }) && own(row, answer))
}

fn answer_of<'a>(row: &'a Ask, id: &str) -> Option<&'a PartAnswer> {
    row.part(id).and_then(|part| part.answer.as_ref())
}

fn chosen_values(options: &[(String, String)], chosen: &[String]) -> Option<Vec<String>> {
    chosen.iter().map(|id| id.strip_prefix('o').and_then(|n| n.parse::<usize>().ok()).and_then(|n| n.checked_sub(1)).and_then(|at| options.get(at)).map(|(value, _)| value.clone())).collect()
}

fn value_of(field: &Field, answer: &AnswerValue) -> Option<Value> {
    match (&field.kind, answer) {
        (FieldKind::Fixed(value), _) => Some(json!(value)),
        (FieldKind::Text { least, most }, AnswerValue::Text { text }) => {
            let length = text.chars().count();
            (length >= *least && most.is_none_or(|most| length <= most)).then(|| json!(text))
        }
        (FieldKind::Number { integer, minimum, maximum }, AnswerValue::Text { text }) => {
            let text = text.trim();
            let number = if *integer { text.parse::<i64>().ok().map(|n| n as f64) } else { text.parse::<f64>().ok().filter(|n| n.is_finite()) }?;
            if minimum.is_some_and(|least| number < least) || maximum.is_some_and(|most| number > most) {
                return None;
            }
            if *integer {
                text.parse::<i64>().ok().map(|n| json!(n))
            } else {
                serde_json::Number::from_f64(number).map(Value::Number)
            }
        }
        (FieldKind::Boolean, AnswerValue::Chosen { options }) => match options.as_slice() {
            [one] if one == "o1" => Some(json!(true)),
            [one] if one == "o2" => Some(json!(false)),
            _ => None,
        },
        (FieldKind::One(options), AnswerValue::Chosen { options: chosen }) if chosen.len() == 1 => chosen_values(options, chosen).and_then(|values| values.into_iter().next()).map(Value::String),
        (FieldKind::Many { options, least, most }, AnswerValue::Chosen { options: chosen }) if options.len() == 1 => {
            let values: Vec<String> = match chosen.as_slice() {
                [one] if one == "o1" => vec![options[0].0.clone()],
                [one] if one == "o2" => Vec::new(),
                _ => return None,
            };
            (values.len() >= *least && values.len() <= *most).then(|| json!(values))
        }
        (FieldKind::Many { options, least, most }, AnswerValue::Chosen { options: chosen }) => {
            let values = chosen_values(options, chosen)?;
            (values.len() >= *least && values.len() <= *most).then(|| json!(values))
        }
        _ => None,
    }
}

/// What the server is told of the owner's answer ([`self`]): `accept`
/// with each field's value only for a yes whose every answer fits its
/// field (a required one answered) and is the member's own ([`own`]);
/// `decline` for a no, an answer that does not fit, or one given for them,
/// on an optional field too; `cancel` for an ask still open or withdrawn.
pub fn reply_of(form: &Form, row: &Ask) -> Reply {
    match row.state {
        AskState::Answered => {}
        AskState::Open | AskState::Withdrawn => return Reply::Cancel,
    }
    if !approved(row) {
        return Reply::Decline;
    }
    let mut content = Map::new();
    for (index, field) in form.fields.iter().enumerate() {
        let answer = answer_of(row, &field_part(index));
        let value = match (&field.kind, answer) {
            (FieldKind::Fixed(value), _) => Some(json!(value)),
            (_, Some(answer)) => match value_of(field, &answer.value).filter(|_| own(row, answer)) {
                Some(value) => Some(value),
                None => return Reply::Decline,
            },
            (_, None) => None,
        };
        match value {
            Some(value) => {
                content.insert(field.name.clone(), value);
            }
            None if field.required => return Reply::Decline,
            None => {}
        }
    }
    Reply::Accept(content)
}

/// What the server is told, bare.
pub fn reply_value(reply: &Reply) -> Value {
    match reply {
        Reply::Accept(content) => json!({ "action": "accept", "content": content }),
        Reply::Decline => json!({ "action": "decline" }),
        Reply::Cancel => json!({ "action": "cancel" }),
    }
}

/// The JSON-RPC response to a server's elicitation `id`.
pub fn response(id: &Value, reply: &Reply) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "result": reply_value(reply) })
}

/// What a 2026-07-28 server asks before it goes on with a request.
#[derive(Clone, PartialEq)]
pub struct Asked {
    /// Each elicitation's `params`, under the server's own key for it. None:
    /// it only asks to be asked again.
    pub forms: Vec<(String, Value)>,
    /// Its own state, carried back to it as it is: never read, shown or
    /// logged.
    pub state: Option<String>,
}

/// An answer of `resultType: "input_required"` to a request of `method`,
/// read strictly: at most [`ASKED_MOST`] elicitations and nothing else, and
/// a state of at most [`STATE_MOST`] bytes, one of the two at least. An
/// error says why the request is refused, before anyone is asked.
pub fn read_asked(method: &str, result: &Value) -> Result<Asked, &'static str> {
    if !ASKING.contains(&method) {
        return Err("a method that may not ask for anything");
    }
    let state = match result.get("requestState") {
        None | Some(Value::Null) => None,
        Some(Value::String(state)) if state.len() <= STATE_MOST => Some(state.clone()),
        Some(_) => return Err("a state that is no string, or too long"),
    };
    let none = Map::new();
    let asked = match result.get("inputRequests") {
        None | Some(Value::Null) => &none,
        Some(Value::Object(asked)) => asked,
        Some(_) => return Err("requests that are no object"),
    };
    if asked.len() > ASKED_MOST || (asked.is_empty() && state.is_none()) {
        return Err("too many requests, or none");
    }
    let mut forms = Vec::with_capacity(asked.len());
    for (key, request) in asked {
        if key.chars().count() > WORDS_MOST {
            return Err("a request under a long key");
        }
        if request.get("method").and_then(Value::as_str) != Some(METHOD) {
            return Err("something other than an elicitation");
        }
        forms.push((key.clone(), request.get("params").cloned().unwrap_or(Value::Null)));
    }
    Ok(Asked { forms, state })
}

/// Whether a message answers what a 2026-07-28 server asks, or carries its
/// state: the hub's alone to send ([`answering`]).
pub fn answers_asked(message: &Value) -> bool {
    message.get("params").is_some_and(|params| ["inputResponses", "requestState"].iter().any(|key| params.get(key).is_some()))
}

/// `message` sent again under `id` with what the server asked for: `replies`
/// under its own keys, and its state as it gave it.
pub fn answering(message: &Value, id: &str, replies: Map<String, Value>, state: Option<String>) -> Value {
    let mut message = message.clone();
    message["id"] = json!(id);
    if !replies.is_empty() {
        message["params"]["inputResponses"] = Value::Object(replies);
    }
    if let Some(state) = state {
        message["params"]["requestState"] = Value::String(state);
    }
    message
}

#[cfg(test)]
mod tests {
    use super::*;
    use pill_proto::Actor;

    fn owner() -> MemberId {
        "mem_01M9TN96KTDXF1RXJTKQ1EFZ83".parse().unwrap()
    }

    fn request(params: Value) -> Value {
        json!({ "jsonrpc": "2.0", "id": 7, "method": METHOD, "params": params })
    }

    fn send_form() -> Form {
        read_request(
            &request(json!({
                "message": "Send this email to lee@example.com?\nSubject: Plans",
                "requestedSchema": {
                    "type": "object",
                    "properties": {
                        "note": { "type": "string", "title": "A note to add", "maxLength": 20 },
                        "copies": { "type": "integer", "minimum": 1, "maximum": 3 },
                        "urgent": { "type": "boolean" },
                        "folder": { "type": "string", "oneOf": [{ "const": "inbox", "title": "Inbox" }, { "const": "later", "title": "Later" }] },
                        "labels": { "type": "array", "items": { "type": "string", "enum": ["a", "b", "c"] }, "maxItems": 2 },
                        "kind": { "type": "string", "enum": ["mail"] }
                    },
                    "required": ["copies", "folder"]
                }
            })),
            &[],
        )
        .unwrap()
    }

    fn ask(form: &Form, answers: &[(&str, AnswerValue)], state: AskState) -> Ask {
        use pill_proto::{Part, Revision, Stamp};
        let raise = raise_of(&"thr_01M9TN96KTDXF1RXJTKQ1EFZ83".parse().unwrap(), form, "Gmail", &owner());
        let parts = raise
            .parts
            .iter()
            .map(|part| {
                let id = part.id.clone().unwrap();
                let answer = answers.iter().find(|(at, _)| *at == id).map(|(_, value)| serde_json::from_value::<PartAnswer>(json!({ "value": value, "by": owner(), "at": 1, "through": "web" })).unwrap());
                Part { id, spec: part.spec.clone(), required: part.required, recommended: None, on: None, answer, asked_again: None, blocks: Vec::new(), when: part.when.clone(), updated_rev: Revision::ZERO, edited_by_member: false, edited_rev: None }
            })
            .collect();
        Ask {
            retention_sources: Default::default(),
            merged: Vec::new(),
            combined: None,
            from: pill_proto::AskFrom::Pill,
            on_channel: None,
            channel_prompt: None,
            id: "ask_01M9TN96KTDXF1RXJTKQ1EFZ83".parse().unwrap(),
            item: None,
            thread: raise.thread.clone(),
            to: raise.to.clone(),
            for_hive: None,
            for_hive_sandbox: None,
            via: None,
            title: raise.title.clone(),
            attachments: Vec::new(),
            blocking: false,
            gate: None,
            gates: Vec::new(),
            state,
            parts,
            together: raise.together,
            raised: Stamp { by: Actor::Hub, at: 1 },
            withdrawn: None,
            held: None,
            surfaced_at: None,
            surfaced_rev: None,
            proved: Vec::new(),
            turn: None,
            project: None,
            behind: 0,
            own_rev: None,
            pinned_deliverables_count: 0,
            pins_rev: Revision::ZERO,
            rev: Revision::ZERO,
            created_rev: Revision::ZERO,
            brief: Default::default(),
            blocks: Vec::new(),
            updates: Vec::new(),
            retired_parts: Vec::new(),
            record_raised: false,
            always_scope: None,
            from_routine: None,
        }
    }

    #[test]
    fn the_hub_says_it_answers_form_elicitation_alone_as_a_session_opens() {
        let init = json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": { "capabilities": { "roots": {}, "elicitation": { "url": {} } } } });
        let said = with_elicitation(&init);
        assert_eq!(said["params"]["capabilities"]["elicitation"], json!({ "form": {} }), "the harness's url mode is never said");
        assert_eq!(said["params"]["capabilities"]["roots"], json!({}), "the rest is kept");
        let bare = with_elicitation(&json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize" }));
        assert_eq!(bare["params"]["capabilities"]["elicitation"], json!({ "form": {} }));
        let call = json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {} });
        assert_eq!(with_elicitation(&call), call, "only an initialize");
    }

    #[test]
    fn a_request_is_read_strictly_and_scrubbed() {
        let form = send_form();
        assert_eq!(form.message, "Send this email to lee@example.com?\nSubject: Plans");
        assert_eq!(form.fields.len(), 6);
        let by_name = |name: &str| form.fields.iter().find(|field| field.name == name).unwrap();
        assert_eq!(by_name("note").kind, FieldKind::Text { least: 0, most: Some(20) });
        assert_eq!(by_name("note").title, "A note to add");
        assert!(by_name("copies").required && !by_name("note").required);
        assert_eq!(by_name("kind").kind, FieldKind::Fixed("mail".into()));
        assert!(matches!(&by_name("labels").kind, FieldKind::Many { least: 0, most: 2, .. }));

        let secret = "ya29.a-secret-access-token";
        let scrubbed = read_request(&request(json!({ "message": format!("token {secret}") })), &[secret.to_owned()]).unwrap();
        assert!(!scrubbed.message.contains(secret), "{}", scrubbed.message);

        for (params, why) in [
            (json!({ "mode": "url", "message": "Open this", "url": "https://example.com" }), "form"),
            (json!({ "message": "" }), "no message"),
            (json!({ "message": "x", "requestedSchema": { "type": "string" } }), "not an object"),
            (json!({ "message": "x", "requestedSchema": { "type": "object", "properties": { "a": { "type": "object" } } } }), "not a string"),
            (json!({ "message": "x", "requestedSchema": { "type": "object", "properties": { "a": { "type": "string", "enum": ["x", "x"] } } } }), "twice"),
            (json!({ "message": "x", "requestedSchema": { "type": "object", "properties": { "a": { "type": "string", "minLength": 9, "maxLength": 2 } } } }), "minLength"),
        ] {
            let refused = read_request(&request(params.clone()), &[]).unwrap_err();
            assert!(refused.contains(why), "{params}: {refused}");
        }
        let many: Map<String, Value> = (0..=FIELDS_MOST).map(|n| (format!("f{n}"), json!({ "type": "string" }))).collect();
        assert!(read_request(&request(json!({ "message": "x", "requestedSchema": { "type": "object", "properties": many } })), &[]).is_err());
        assert!(read_request(&json!({ "jsonrpc": "2.0", "method": METHOD, "params": { "message": "x" } }), &[]).is_err(), "a notification is no request");
    }

    #[test]
    fn the_ask_opens_with_its_approval_and_shows_the_fields_once_approved() {
        let form = send_form();
        let raise = raise_of(&"thr_01M9TN96KTDXF1RXJTKQ1EFZ83".parse().unwrap(), &form, "Google Workspace (gmail)", &owner());
        assert_eq!(raise.title, "Send this email to lee@example.com?");
        assert!(raise.together && !raise.blocking && raise.thread.is_some());
        assert_eq!(raise.to, Some(owner()), "the member's alone, never a Hive's");
        let PartSpec::Approve { action, does, place, undo } = &raise.parts[0].spec else { panic!("{:?}", raise.parts[0]) };
        assert_eq!((raise.parts[0].id.as_deref(), action.as_str(), place.as_str()), (Some(APPROVE), "Send this email to lee@example.com?", "Google Workspace (gmail)"));
        assert_eq!(does, &form.message);
        assert!(!undo.is_empty());
        // The fixed field is never asked; every other is, once approved.
        assert_eq!(raise.parts.len(), 6);
        assert!(raise.parts[1..].iter().all(|part| part.when.is_some()));
        assert!(pill_proto::check_parts(&raise.parts).is_empty(), "{:?}", pill_proto::check_parts(&raise.parts));
    }

    #[test]
    fn an_approval_accepts_with_typed_values_and_anything_else_declines_or_cancels() {
        let form = send_form();
        let index = |name: &str| field_part(form.fields.iter().position(|field| field.name == name).unwrap());
        let (copies, folder, urgent, labels, note) = (index("copies"), index("folder"), index("urgent"), index("labels"), index("note"));
        let yes = |more: Vec<(String, AnswerValue)>| {
            let mut answers: Vec<(String, AnswerValue)> = vec![(APPROVE.into(), AnswerValue::Yes)];
            answers.extend(more);
            answers
        };
        let reply = |answers: Vec<(String, AnswerValue)>, state: AskState| {
            let answers: Vec<(&str, AnswerValue)> = answers.iter().map(|(id, value)| (id.as_str(), value.clone())).collect();
            reply_of(&form, &ask(&form, &answers, state))
        };
        let full = yes(vec![
            (copies.clone(), AnswerValue::Text { text: " 2 ".into() }),
            (folder.clone(), AnswerValue::Chosen { options: vec!["o2".into()] }),
            (urgent.clone(), AnswerValue::Chosen { options: vec!["o1".into()] }),
            (labels.clone(), AnswerValue::Chosen { options: vec!["o1".into(), "o3".into()] }),
        ]);
        let Reply::Accept(content) = reply(full.clone(), AskState::Answered) else { panic!("accepted") };
        assert_eq!(Value::Object(content), json!({ "copies": 2, "folder": "later", "urgent": true, "labels": ["a", "c"], "kind": "mail" }));
        assert_eq!(response(&json!(7), &reply(full.clone(), AskState::Answered))["result"]["action"], "accept");

        assert_eq!(reply(vec![(APPROVE.into(), AnswerValue::No)], AskState::Answered), Reply::Decline, "a no");
        assert_eq!(reply(full.clone(), AskState::Withdrawn), Reply::Cancel, "withdrawn");
        assert_eq!(reply(Vec::new(), AskState::Open), Reply::Cancel, "nobody answered");
        assert_eq!(reply(yes(vec![(folder.clone(), AnswerValue::Chosen { options: vec!["o1".into()] })]), AskState::Answered), Reply::Decline, "a required field unanswered");
        let bad = |field: &str, value: AnswerValue| {
            let mut answers = full.clone();
            answers.retain(|(id, _)| id != field);
            answers.push((field.to_owned(), value));
            reply(answers, AskState::Answered)
        };
        assert_eq!(bad(&copies, AnswerValue::Text { text: "9".into() }), Reply::Decline, "past its maximum");
        assert_eq!(bad(&copies, AnswerValue::Text { text: "two".into() }), Reply::Decline, "not a number");
        assert_eq!(bad(&labels, AnswerValue::Chosen { options: vec!["o1".into(), "o2".into(), "o3".into()] }), Reply::Decline, "past maxItems");
        assert_eq!(bad(&folder, AnswerValue::Chosen { options: vec!["o9".into()] }), Reply::Decline, "no such option");
        assert_eq!(bad(&note, AnswerValue::Text { text: "x".repeat(21) }), Reply::Decline, "past maxLength");
        assert_eq!(response(&json!("e1"), &Reply::Cancel), json!({ "jsonrpc": "2.0", "id": "e1", "result": { "action": "cancel" } }));
    }

    /// Only the word of the member it is addressed to is an answer: a yes, or
    /// any field's value (an optional one too), that a Hive or the owner's
    /// assistant gave for them, that another member gave, that names nobody
    /// or that lapsed declines the whole.
    #[test]
    fn only_the_members_own_answers_are_sent_as_accepted() {
        let form = send_form();
        let index = |name: &str| field_part(form.fields.iter().position(|field| field.name == name).unwrap());
        let (copies, folder, note) = (index("copies"), index("folder"), index("note"));
        let answers = [
            (APPROVE, AnswerValue::Yes),
            (copies.as_str(), AnswerValue::Text { text: "2".into() }),
            (folder.as_str(), AnswerValue::Chosen { options: vec!["o1".into()] }),
            (note.as_str(), AnswerValue::Text { text: "Thanks".into() }),
        ];
        let whole = ask(&form, &answers, AskState::Answered);
        let accepted = Reply::Accept(json!({ "copies": 2, "folder": "inbox", "note": "Thanks", "kind": "mail" }).as_object().unwrap().clone());
        assert!(approved(&whole));
        assert_eq!(reply_of(&form, &whole), accepted);

        let changed = |part: &str, change: &Value| {
            let mut row = whole.clone();
            let slot = row.parts.iter_mut().find(|slot| slot.id == part).unwrap();
            let mut answer = serde_json::to_value(slot.answer.as_ref().unwrap()).unwrap();
            answer.as_object_mut().unwrap().extend(change.as_object().unwrap().clone());
            slot.answer = Some(serde_json::from_value(answer).unwrap());
            row
        };
        for change in [
            json!({ "by": null }),
            json!({ "through": pill_proto::ask::ASSISTANT_THROUGH }),
            json!({ "hive": "thr_01M9TN96KTDXF1RXJTKQ1EFZ83" }),
            json!({ "by": null, "hive": "thr_01M9TN96KTDXF1RXJTKQ1EFZ83" }),
            json!({ "lapsed": "it changed since" }),
            json!({ "by": "mem_01M9TN96KTDXF1RXJTKQ1EFZ84" }),
        ] {
            for (part, _) in &answers {
                let row = changed(part, &change);
                assert_eq!(approved(&row), *part != APPROVE, "`{part}` {change}");
                assert_eq!(reply_of(&form, &row), Reply::Decline, "`{part}` {change}");
            }
        }

        // One kept as `always` is a yes.
        assert_eq!(reply_of(&form, &changed(APPROVE, &json!({ "value": { "kind": "always" } }))), accepted);
        // Addressed to no one, any member's own word is one, and still no
        // assistant's.
        let mut open_to_all = changed(APPROVE, &json!({ "by": "mem_01M9TN96KTDXF1RXJTKQ1EFZ84" }));
        open_to_all.to = None;
        assert_eq!(reply_of(&form, &open_to_all), accepted);
        let mut for_them = changed(APPROVE, &json!({ "through": pill_proto::ask::ASSISTANT_THROUGH }));
        for_them.to = None;
        assert_eq!(reply_of(&form, &for_them), Reply::Decline);
    }

    /// What a 2026-07-28 server asks in an answer: elicitations alone, held
    /// to their bounds, its state carried whole; anything else refuses the
    /// request with nobody asked.
    #[test]
    fn what_a_stateless_server_asks_is_read_strictly() {
        let form = json!({ "method": METHOD, "params": { "message": "Go on?" } });
        let asked = read_asked("tools/call", &json!({ "resultType": "input_required", "inputRequests": { "confirm": form }, "requestState": "s-1" })).ok().unwrap();
        assert_eq!((asked.forms.as_slice(), asked.state.as_deref()), (&[("confirm".to_owned(), form["params"].clone())][..], Some("s-1")));
        assert_eq!(read_params(Some(&asked.forms[0].1), &[]).unwrap().message, "Go on?");
        let again = read_asked("tools/call", &json!({ "requestState": "s-2" })).ok().unwrap();
        assert!(again.forms.is_empty() && again.state.is_some(), "only asked again");

        let many: Map<String, Value> = (0..=ASKED_MOST).map(|n| (n.to_string(), form.clone())).collect();
        for (method, result) in [
            ("tools/list", json!({ "inputRequests": { "a": form } })),
            ("tools/call", json!({})),
            ("tools/call", json!({ "inputRequests": {} })),
            ("tools/call", json!({ "inputRequests": [form] })),
            ("tools/call", json!({ "inputRequests": many })),
            ("tools/call", json!({ "inputRequests": { "a": form, "b": { "method": "sampling/createMessage", "params": {} } } })),
            ("tools/call", json!({ "inputRequests": { "a": { "method": "roots/list" } } })),
            ("tools/call", json!({ "inputRequests": { "a": {} } })),
            ("tools/call", json!({ "inputRequests": { "a": form }, "requestState": { "a": 1 } })),
            ("tools/call", json!({ "requestState": "s".repeat(STATE_MOST + 1) })),
        ] {
            assert!(read_asked(method, &result).is_err(), "{method} {result}");
        }
        assert!(read_params(Some(&json!({ "mode": "url", "message": "Open", "url": "https://example.com" })), &[]).is_err());

        let call = json!({ "jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": { "name": "send", "arguments": { "to": "lee" } } });
        assert!(!answers_asked(&call));
        let sent = answering(&call, "again-1", Map::from_iter([("confirm".to_owned(), reply_value(&Reply::Accept(Map::new())))]), Some("s-1".into()));
        assert_eq!(sent, json!({ "jsonrpc": "2.0", "id": "again-1", "method": "tools/call", "params": { "name": "send", "arguments": { "to": "lee" }, "inputResponses": { "confirm": { "action": "accept", "content": {} } }, "requestState": "s-1" } }));
        assert!(answers_asked(&sent));
        assert!(!answers_asked(&json!({ "method": "tools/call", "params": { "arguments": { "requestState": "a tool's own" } } })), "a tool's own argument is its own");
    }

    /// A field whose schema says no `maxLength` takes words of any length:
    /// many paragraphs past 25,000 characters go back whole. One that says
    /// one is still held to it.
    #[test]
    fn words_are_held_only_to_the_servers_own_max_length() {
        let form = read_request(
            &request(json!({
                "message": "Reply to Lee?",
                "requestedSchema": {
                    "type": "object",
                    "properties": {
                        "body": { "type": "string", "title": "Your reply" },
                        "subject": { "type": "string", "title": "Subject", "maxLength": 30, "minLength": 2 }
                    },
                    "required": ["body"]
                }
            })),
            &[],
        )
        .unwrap();
        let by_name = |name: &str| form.fields.iter().find(|field| field.name == name).unwrap();
        assert_eq!(by_name("body").kind, FieldKind::Text { least: 0, most: None });
        assert_eq!(by_name("subject").kind, FieldKind::Text { least: 2, most: Some(30) });
        let index = |name: &str| field_part(form.fields.iter().position(|field| field.name == name).unwrap());
        let (body, subject) = (index("body"), index("subject"));
        let long = (0..700).map(|n| format!("Paragraph {n}: the whole reply, word for word.")).collect::<Vec<_>>().join("\n\n");
        assert!(long.chars().count() > 25_000);
        let reply = |subject_words: &str| {
            let answers = [(APPROVE, AnswerValue::Yes), (body.as_str(), AnswerValue::Text { text: long.clone() }), (subject.as_str(), AnswerValue::Text { text: subject_words.into() })];
            reply_of(&form, &ask(&form, &answers, AskState::Answered))
        };
        let Reply::Accept(content) = reply("Plans") else { panic!("accepted") };
        assert_eq!(content["body"], json!(long), "whole");
        assert_eq!(reply("s".repeat(31).as_str()), Reply::Decline, "past the server's own maxLength");
        // A schema whose least is past its most is still refused.
        let wrong = read_request(&request(json!({ "message": "M", "requestedSchema": { "type": "object", "properties": { "x": { "type": "string", "minLength": 5, "maxLength": 2 } } } })), &[]);
        assert!(wrong.is_err());
    }
}
