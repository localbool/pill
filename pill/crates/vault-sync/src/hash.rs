//! An item's keyed fingerprint: HMAC-SHA256, under its source's own key,
//! of the item's canonical form (its kind, label, username, password, urls
//! normalized and sorted, TOTP URI and notes; never its id, vault or
//! timestamps). Keyed so a fingerprint kept in the clear beside a sealed
//! value tells nothing of the value without the source's key; canonical so
//! the same item gives the same fingerprint on every machine and the hub.

use std::collections::BTreeSet;

use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

use crate::ExternalItem;

/// What a fingerprint begins with: its version.
pub const HASH_PREFIX: &str = "h1:";

/// HMAC-SHA256 (RFC 2104) of `message` under `key`.
pub fn hmac_sha256(key: &[u8], message: &[u8]) -> [u8; 32] {
    const BLOCK: usize = 64;
    let mut padded = Zeroizing::new(if key.len() > BLOCK { Sha256::digest(key).to_vec() } else { key.to_vec() });
    padded.resize(BLOCK, 0);
    let inner_pad: Zeroizing<Vec<u8>> = Zeroizing::new(padded.iter().map(|b| b ^ 0x36).collect());
    let outer_pad: Zeroizing<Vec<u8>> = Zeroizing::new(padded.iter().map(|b| b ^ 0x5c).collect());
    let mut inner = Sha256::new();
    inner.update(&inner_pad[..]);
    inner.update(message);
    let inner = inner.finalize();
    let mut outer = Sha256::new();
    outer.update(&outer_pad[..]);
    outer.update(inner);
    outer.finalize().into()
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Lowercase hex read back; none if it is not.
pub fn unhex(text: &str) -> Option<Zeroizing<Vec<u8>>> {
    let text = text.trim();
    if !text.len().is_multiple_of(2) {
        return None;
    }
    let mut out = Zeroizing::new(Vec::with_capacity(text.len() / 2));
    for pair in text.as_bytes().chunks(2) {
        let pair = std::str::from_utf8(pair).ok()?;
        out.push(u8::from_str_radix(pair, 16).ok()?);
    }
    Some(out)
}

/// The canonical bytes of an item: each field length-prefixed in a fixed
/// order, urls normalized, deduplicated and sorted. Wiped when dropped.
pub fn canonical(item: &ExternalItem) -> Zeroizing<Vec<u8>> {
    let mut out = Zeroizing::new(Vec::with_capacity(256));
    let mut field = |bytes: &[u8]| {
        out.extend_from_slice(&(bytes.len() as u64).to_be_bytes());
        out.extend_from_slice(bytes);
    };
    field(b"pill.vault_sync.item.v1");
    field(item.kind.as_str().as_bytes());
    field(item.label.trim().as_bytes());
    field(item.username.trim().as_bytes());
    field(item.password.as_bytes());
    let mut urls: Vec<String> = item.urls.iter().map(|url| crate::domain::normalize_url(url).unwrap_or_else(|| url.trim().to_owned())).collect();
    urls.sort();
    urls.dedup();
    field(&(urls.len() as u64).to_be_bytes());
    for url in &urls {
        field(url.as_bytes());
    }
    field(item.totp_uri.as_deref().map(str::trim).unwrap_or_default().as_bytes());
    field(item.notes.as_deref().unwrap_or_default().as_bytes());
    out
}

/// An item's keyed fingerprint under its source's key: `h1:` and 64 hex.
pub fn item_hash(salt: &[u8], item: &ExternalItem) -> String {
    format!("{HASH_PREFIX}{}", hex(&hmac_sha256(salt, &canonical(item))))
}

/// As [`item_hash`], the key given in hex (as a pull carries it). A key
/// that is no hex is refused.
pub fn item_hash_hex_salt(salt_hex: &str, item: &ExternalItem) -> Option<String> {
    let salt = unhex(salt_hex)?;
    Some(item_hash(&salt, item))
}

/// The keyed fingerprint of each of `urls` as Pill keeps it (normalized):
/// what is noted at a sync of the urls an item had here, for a later
/// write-back to know them by ([`crate::PushRequest::urls_given`]).
pub fn url_fingerprints(salt: &[u8], urls: &[String]) -> BTreeSet<String> {
    urls.iter().map(|url| url_fingerprint(salt, &crate::domain::normalize_url(url).unwrap_or_else(|| url.trim().to_owned()))).collect()
}

/// One normalized url's keyed fingerprint: 16 hex, enough to tell an item's
/// few urls apart.
pub(crate) fn url_fingerprint(salt: &[u8], url: &str) -> String {
    let mut message = Zeroizing::new(b"pill.vault_sync.url.v1\0".to_vec());
    message.extend_from_slice(url.as_bytes());
    hex(&hmac_sha256(salt, &message)[..8])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item() -> ExternalItem {
        ExternalItem::new("x1", "GitHub").with(|i| {
            i.kind = pill_proto::vault::SecretKind::Password;
            i.username = "alice@example.com".into();
            i.password = "correct horse".into();
            i.urls = vec!["https://github.com/login".into(), "https://GitHub.com/".into()];
        })
    }

    #[test]
    fn hmac_matches_rfc_4231_case_2() {
        let mac = hmac_sha256(b"Jefe", b"what do ya want for nothing?");
        assert_eq!(hex(&mac), "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");
    }

    #[test]
    fn a_fingerprint_is_keyed_canonical_and_blind_to_ids() {
        let a = item_hash(b"salt-a", &item());
        assert!(a.starts_with(HASH_PREFIX) && a.len() == 3 + 64);
        assert_eq!(a, item_hash(b"salt-a", &item()), "deterministic");
        assert_ne!(a, item_hash(b"salt-b", &item()), "keyed");
        let mut moved = item();
        moved.external_id = "other".into();
        moved.vault = Some("Elsewhere".into());
        moved.external_updated_at = Some(9);
        moved.urls.reverse();
        assert_eq!(a, item_hash(b"salt-a", &moved), "ids, vaults, times and url order are not content");
        let mut changed = item();
        changed.password = "Tr0ub4dor".into();
        assert_ne!(a, item_hash(b"salt-a", &changed));
        assert!(!a.contains("correct"));
        assert_eq!(item_hash_hex_salt("0a0b", &item()), Some(item_hash(&[0x0a, 0x0b], &item())));
        assert_eq!(item_hash_hex_salt("zz", &item()), None);
    }

    #[test]
    fn a_urls_fingerprint_is_keyed_and_of_its_normalized_form() {
        let of = |salt: &[u8], url: &str| url_fingerprints(salt, &[url.to_owned()]);
        assert_eq!(of(b"a", "https://GitHub.com/login?x=1"), of(b"a", "https://github.com/login"));
        assert_ne!(of(b"a", "https://github.com/login"), of(b"b", "https://github.com/login"), "keyed");
        assert_ne!(of(b"a", "https://github.com/login"), of(b"a", "https://github.com/"));
        assert!(of(b"a", "https://github.com/").iter().all(|print| print.len() == 16 && print.bytes().all(|b| b.is_ascii_hexdigit())));
    }
}
