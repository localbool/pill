//! Protocol buffers read with no schema at hand, for harnesses that keep
//! their sessions as them (Antigravity): a message reads as a JSON object
//! whose keys are its fields' numbers, so a harness's shape can point into
//! it as into any line (`/20/7/1`).
//!
//! What the wire says of a field is only how long it is, so its bytes are
//! read as the likeliest of what they could be: text where they are UTF-8
//! with no control characters but tabs and line ends, unless they begin
//! with one of those (the very bytes a message's field 1 begins with) and
//! read whole as a message; else a message, where they read whole as one;
//! else text, where they are UTF-8; else left out. A field given more than
//! once is a list of its values in order; once, its value alone. Numbers
//! (varints and fixed widths) are numbers.

use serde_json::{Map, Value};

/// How deep messages in messages are read: deeper ones are left out.
const DEPTH: usize = 64;
/// The most bytes a message is read from: a larger one is not read.
const BYTES_MOST: usize = 64 << 20;
/// The most fields read for one message, its messages in it and every
/// guess at whether a field's bytes are a message counted together: past
/// it, the message is not read. Reading costs no more than this however its
/// bytes are made.
const FIELDS_MOST: usize = 1_000_000;

/// A message's bytes as an object, or nothing where they are not one (or
/// are more than [`BYTES_MOST`] or [`FIELDS_MOST`]).
pub fn message(bytes: &[u8]) -> Option<Value> {
    if bytes.len() > BYTES_MOST {
        return None;
    }
    let mut budget = FIELDS_MOST;
    read(bytes, 0, &mut budget).map(Value::Object)
}

fn read(bytes: &[u8], depth: usize, budget: &mut usize) -> Option<Map<String, Value>> {
    if depth > DEPTH {
        return None;
    }
    let mut out = Map::new();
    let mut at = 0;
    while at < bytes.len() {
        *budget = budget.checked_sub(1)?;
        let tag = varint(bytes, &mut at)?;
        let (field, wire) = (tag >> 3, tag & 7);
        if field == 0 || field > (1 << 29) - 1 {
            return None;
        }
        let value = match wire {
            0 => Some(Value::from(varint(bytes, &mut at)?)),
            1 => Some(Value::from(u64::from_le_bytes(take(bytes, &mut at, 8)?.try_into().ok()?))),
            5 => Some(Value::from(u32::from_le_bytes(take(bytes, &mut at, 4)?.try_into().ok()?))),
            2 => {
                let len = usize::try_from(varint(bytes, &mut at)?).ok()?;
                field_bytes(take(bytes, &mut at, len)?, depth, budget)
            }
            _ => return None,
        };
        let Some(value) = value else { continue };
        let key = field.to_string();
        // No value read off the wire is a list: one there is this field's,
        // given more than once.
        match out.get_mut(&key) {
            Some(Value::Array(list)) => list.push(value),
            Some(first) => {
                let taken = first.take();
                *first = Value::Array(vec![taken, value]);
            }
            None => {
                out.insert(key, value);
            }
        }
    }
    Some(out)
}

/// A length-delimited field: text, a message, or nothing.
fn field_bytes(bytes: &[u8], depth: usize, budget: &mut usize) -> Option<Value> {
    let text = std::str::from_utf8(bytes).ok();
    if let Some(text) = text.filter(|text| !text.chars().any(|c| c.is_control() && !matches!(c, '\t' | '\n' | '\r'))) {
        // A message whose field 1 is short text looks like text itself:
        // a line end, its length, the text.
        if matches!(bytes.first(), Some(b'\t' | b'\n' | b'\r'))
            && let Some(inner) = read(bytes, depth + 1, budget)
        {
            return Some(Value::Object(inner));
        }
        return Some(Value::String(text.to_owned()));
    }
    if let Some(inner) = read(bytes, depth + 1, budget) {
        return Some(Value::Object(inner));
    }
    text.map(|text| Value::String(text.to_owned()))
}

fn varint(bytes: &[u8], at: &mut usize) -> Option<u64> {
    let mut value = 0u64;
    for shift in (0..64).step_by(7) {
        let byte = *bytes.get(*at)?;
        *at += 1;
        value |= u64::from(byte & 0x7f) << shift;
        if byte & 0x80 == 0 {
            return Some(value);
        }
    }
    None
}

fn take<'a>(bytes: &'a [u8], at: &mut usize, len: usize) -> Option<&'a [u8]> {
    let end = at.checked_add(len).filter(|end| *end <= bytes.len())?;
    let taken = &bytes[*at..end];
    *at = end;
    Some(taken)
}

/// Writing messages, for tests that make a harness's files.
#[cfg(test)]
pub mod write {
    /// One field of a message.
    pub enum Field<'a> {
        Number(u64),
        Text(&'a str),
        Message(Vec<(u32, Field<'a>)>),
    }

    pub fn message(fields: &[(u32, Field<'_>)]) -> Vec<u8> {
        let mut out = Vec::new();
        for (number, field) in fields {
            match field {
                Field::Number(n) => {
                    varint(&mut out, u64::from(*number) << 3);
                    varint(&mut out, *n);
                }
                Field::Text(text) => bytes(&mut out, *number, text.as_bytes()),
                Field::Message(inner) => bytes(&mut out, *number, &message(inner)),
            }
        }
        out
    }

    fn bytes(out: &mut Vec<u8>, number: u32, body: &[u8]) {
        varint(out, (u64::from(number) << 3) | 2);
        varint(out, body.len() as u64);
        out.extend_from_slice(body);
    }

    fn varint(out: &mut Vec<u8>, mut n: u64) {
        while n >= 0x80 {
            out.push((n as u8) | 0x80);
            n >>= 7;
        }
        out.push(n as u8);
    }
}

#[cfg(test)]
mod tests {
    use super::write::{Field, message as write};
    use super::*;

    /// Many fields, each given more than once, read in time that grows with
    /// them, not with their square; past the cap on fields, nothing is read.
    #[test]
    fn many_repeated_fields_read_fast_and_too_many_are_not_read() {
        let distinct = 50_000u32;
        let mut fields = Vec::new();
        for n in 1..=distinct {
            fields.push((n, Field::Number(u64::from(n))));
            fields.push((n, Field::Number(u64::from(n) + 1)));
        }
        let bytes = write(&fields);
        let started = std::time::Instant::now();
        let read = message(&bytes).unwrap();
        assert!(started.elapsed() < std::time::Duration::from_secs(2), "{:?}", started.elapsed());
        assert_eq!(read.as_object().unwrap().len(), distinct as usize);
        assert_eq!(read["7"], serde_json::json!([7, 8]));
        assert_eq!(read["50000"], serde_json::json!([50000, 50001]));
        // One field given many times: one list, in order.
        let one: Vec<(u32, Field)> = (0..100_000u64).map(|n| (1, Field::Number(n))).collect();
        let read = message(&write(&one)).unwrap();
        assert_eq!(read["1"].as_array().unwrap().len(), 100_000);
        assert_eq!(read["1"][99_999], 99_999);

        let too_many: Vec<(u32, Field)> = (0..=FIELDS_MOST as u64).map(|n| (1, Field::Number(n))).collect();
        assert!(message(&write(&too_many)).is_none());
        assert!(message(&vec![0u8; BYTES_MOST + 1]).is_none());
    }

    /// Messages nested past the depth read are left out, and nesting does
    /// not make reading cost more than the cap on fields.
    #[test]
    fn deep_nesting_is_cut_off() {
        let mut bytes = write(&[(1, Field::Number(1))]);
        for _ in 0..(DEPTH + 10) {
            let mut outer = vec![(2u8 << 3) | 2];
            let mut len = bytes.len();
            while len >= 0x80 {
                outer.push((len as u8) | 0x80);
                len >>= 7;
            }
            outer.push(len as u8);
            outer.extend_from_slice(&bytes);
            bytes = outer;
        }
        let started = std::time::Instant::now();
        let read = message(&bytes).unwrap();
        assert!(started.elapsed() < std::time::Duration::from_secs(1));
        let mut deepest = 0;
        let mut at = &read;
        while let Some(inner) = at.get("2").filter(|v| v.is_object()) {
            deepest += 1;
            at = inner;
        }
        assert!(deepest <= DEPTH + 1, "{deepest}");
    }

    #[test]
    fn a_message_reads_as_its_fields_by_number() {
        let bytes = write(&[
            (1, Field::Number(15)),
            (20, Field::Message(vec![(1, Field::Text("Done.")), (3, Field::Text("Thinking\nit over"))])),
            (5, Field::Message(vec![(1, Field::Message(vec![(1, Field::Number(1_796_461_283))]))])),
        ]);
        let read = message(&bytes).unwrap();
        assert_eq!(read["1"], 15);
        assert_eq!(read.pointer("/20/1"), Some(&Value::from("Done.")));
        assert_eq!(read.pointer("/20/3"), Some(&Value::from("Thinking\nit over")));
        assert_eq!(read.pointer("/5/1/1"), Some(&Value::from(1_796_461_283u64)));
    }

    #[test]
    fn a_field_given_more_than_once_is_a_list_and_once_its_value_alone() {
        let call = |id: &'static str| Field::Message(vec![(1, Field::Text(id)), (2, Field::Text("run_command"))]);
        let two = message(&write(&[(7, call("call_1")), (7, call("call_2")), (7, call("call_3"))])).unwrap();
        assert_eq!(two.pointer("/7/2/1"), Some(&Value::from("call_3")));
        let one = message(&write(&[(7, call("call_1"))])).unwrap();
        assert_eq!(one.pointer("/7/1"), Some(&Value::from("call_1")));
    }

    #[test]
    fn text_with_control_characters_that_is_no_message_stays_text() {
        // An escape colours a command's output; the bytes read as no message.
        let output = "\u{1b}[31mFAIL\u{1b}[0m one test";
        let read = message(&write(&[(1, Field::Text(output))])).unwrap();
        assert_eq!(read["1"], output);
        // Short text that happens to read as a message is still text.
        assert_eq!(message(&write(&[(2, Field::Text("hi"))])).unwrap()["2"], "hi");
    }

    #[test]
    fn a_message_whose_first_field_is_short_text_is_a_message() {
        // `\n`, then 38 (`&`), then the text: all of it printable.
        let inner = Field::Message(vec![(1, Field::Text("ok  someone/work/store  0.41s (cached)"))]);
        let read = message(&write(&[(21, inner)])).unwrap();
        assert_eq!(read.pointer("/21/1"), Some(&Value::from("ok  someone/work/store  0.41s (cached)")));
        // Text that begins with a line end and is no message stays text.
        let text = "\nThe command exited with code 0.";
        assert_eq!(message(&write(&[(1, Field::Text(text))])).unwrap()["1"], text);
    }

    #[test]
    fn bytes_that_are_neither_text_nor_a_message_are_left_out() {
        let mut bytes = write(&[(1, Field::Number(3))]);
        bytes.extend_from_slice(&[(2 << 3) | 2, 3, 0xff, 0xfe, 0x07]);
        let read = message(&bytes).unwrap();
        assert_eq!(read["1"], 3);
        assert!(read.get("2").is_none(), "{read}");
    }

    #[test]
    fn what_is_not_a_message_reads_as_none() {
        assert_eq!(message(&[0x0a, 0x05, b'a']), None, "a field longer than the bytes");
        assert_eq!(message(&[0x00]), None, "field number 0");
        assert_eq!(message(&[0x0b]), None, "a group, which no harness here writes");
        assert_eq!(message(&[]), Some(Value::Object(Map::new())));
    }
}
