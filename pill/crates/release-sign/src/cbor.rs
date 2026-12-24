//! As much CBOR (RFC 8949) as a security key's answer to an enrollment is
//! made of: integers, byte and text strings, arrays, maps, `true`, `false`
//! and `null`, each of a length said up front. Anything else, a map naming a
//! key twice, and anything nested deeper than such an answer goes, is
//! refused.

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Value {
    Int(i64),
    Bytes(Vec<u8>),
    Text(String),
    Array(Vec<Value>),
    Map(Vec<(Value, Value)>),
    Bool(bool),
    Null,
}

const DEPTH: usize = 8;

impl Value {
    /// The value a map holds under `key`.
    pub fn get(&self, key: &Value) -> Option<&Value> {
        match self {
            Value::Map(pairs) => pairs.iter().find(|(k, _)| k == key).map(|(_, v)| v),
            _ => None,
        }
    }

    pub fn bytes(&self) -> Option<&[u8]> {
        match self {
            Value::Bytes(bytes) => Some(bytes),
            _ => None,
        }
    }
}

/// Reads one value, and answers what follows it.
pub fn read(bytes: &[u8]) -> Result<(Value, &[u8]), String> {
    let mut left = bytes;
    let value = item(&mut left, 0)?;
    Ok((value, left))
}

fn take<'a>(left: &mut &'a [u8], n: usize) -> Result<&'a [u8], String> {
    if left.len() < n {
        return Err("CBOR cut short".into());
    }
    let (head, rest) = left.split_at(n);
    *left = rest;
    Ok(head)
}

fn item(left: &mut &[u8], depth: usize) -> Result<Value, String> {
    if depth > DEPTH {
        return Err("CBOR nested too deep".into());
    }
    let first = take(left, 1)?[0];
    let (major, info) = (first >> 5, first & 0x1f);
    if major == 7 {
        return match info {
            20 => Ok(Value::Bool(false)),
            21 => Ok(Value::Bool(true)),
            22 => Ok(Value::Null),
            _ => Err(format!("CBOR of a kind not taken (0x{first:02x})")),
        };
    }
    let n = match info {
        0..=23 => u64::from(info),
        24..=27 => take(left, 1 << (info - 24))?.iter().fold(0, |n, b| n << 8 | u64::from(*b)),
        _ => return Err("CBOR of a length not said up front".into()),
    };
    let int = i64::try_from(n).map_err(|_| "a CBOR number too large".to_owned());
    // A length no longer than what is left holds every loop below to it.
    let len = usize::try_from(n).ok().filter(|n| *n <= left.len()).ok_or_else(|| "CBOR cut short".to_owned());
    match major {
        0 => int.map(Value::Int),
        1 => int.map(|n| Value::Int(-1 - n)),
        2 => Ok(Value::Bytes(take(left, len?)?.to_vec())),
        3 => String::from_utf8(take(left, len?)?.to_vec()).map(Value::Text).map_err(|_| "CBOR text that is not UTF-8".into()),
        4 => (0..len?).map(|_| item(left, depth + 1)).collect::<Result<_, _>>().map(Value::Array),
        5 => {
            let mut pairs: Vec<(Value, Value)> = Vec::new();
            for _ in 0..len? {
                let key = item(left, depth + 1)?;
                if pairs.iter().any(|(k, _)| *k == key) {
                    return Err("a CBOR map naming a key twice".into());
                }
                let value = item(left, depth + 1)?;
                pairs.push((key, value));
            }
            Ok(Value::Map(pairs))
        }
        _ => Err("CBOR of a kind not taken (a tag)".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_kind_reads_and_what_follows_is_left() {
        let (value, left) = read(&[0xa3, 0x01, 0x02, 0x20, 0x43, 1, 2, 3, 0x61, b'a', 0x82, 0xf5, 0x39, 0x01, 0x00, 0xff]).unwrap();
        assert_eq!(left, [0xff]);
        assert_eq!(value.get(&Value::Int(1)), Some(&Value::Int(2)));
        assert_eq!(value.get(&Value::Int(-1)).and_then(Value::bytes), Some(&[1u8, 2, 3][..]));
        assert_eq!(value.get(&Value::Text("a".into())), Some(&Value::Array(vec![Value::Bool(true), Value::Int(-257)])));
    }

    #[test]
    fn what_is_not_taken_is_refused_not_panicked_on() {
        for bad in [
            &[][..],
            &[0x18],                      // a number with no byte after it
            &[0x42, 1],                   // two bytes, one there
            &[0x5f, 0xff],                // a length not said
            &[0xa2, 1, 1, 1, 2],          // a key twice
            &[0xc0, 0x00],                // a tag
            &[0xfb, 0, 0, 0, 0, 0, 0, 0, 0], // a float
            &[0x61, 0xff],                // text not UTF-8
            &[0x9b, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff], // more than there is
            &[0x1b, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff], // past i64
            &[0x81; 40],                  // nested
        ] {
            assert!(read(bad).is_err(), "{bad:02x?}");
        }
    }
}
