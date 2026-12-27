//! Pictures for icons. A member, or a thread whose tools hold
//! `picture_upload` (a project's Hive), uploads one with `picture.upload`; the hub
//! keeps its bytes here, one file per picture named by its hash, and gives
//! the record only where it is (`sha256:` and the hash), its type and its
//! size. Clients read a kept picture back over sync. Only PNG, JPEG, GIF
//! and WebP are kept, found by their first bytes, never by what the sender
//! says, and none larger than [`PICTURE_MOST`].

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use pill_proto::PICTURE_MOST;
use sha2::{Digest, Sha256};

#[derive(Clone, Debug)]
pub struct Pictures {
    dir: PathBuf,
    /// Those kept for commands the record has not answered yet, and for how
    /// many ([`Pictures::put_for_now`]): each new with them, and none's yet.
    in_doubt: Arc<Mutex<HashMap<String, usize>>>,
}

/// A picture as it is kept: its type and its bytes.
#[derive(Clone, Debug, PartialEq)]
pub struct Picture {
    pub media_type: &'static str,
    pub bytes: Vec<u8>,
}

impl Pictures {
    /// Pictures kept under `dir`, made when the first one is kept.
    pub fn new(dir: PathBuf) -> Pictures {
        Pictures { dir, in_doubt: Arc::default() }
    }

    /// Where a picture is kept.
    pub fn at_of(bytes: &[u8]) -> String {
        let digest = Sha256::digest(bytes);
        let mut hex = String::with_capacity(64);
        for byte in digest {
            hex.push_str(&format!("{byte:02x}"));
        }
        format!("sha256:{hex}")
    }

    /// The type a picture is, by its first bytes, or none for anything that
    /// is not a picture this hub keeps.
    pub fn kind_of(bytes: &[u8]) -> Option<&'static str> {
        if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
            Some("image/png")
        } else if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
            Some("image/jpeg")
        } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
            Some("image/gif")
        } else if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
            Some("image/webp")
        } else {
            None
        }
    }

    fn path(&self, at: &str) -> Option<PathBuf> {
        let hex = at.strip_prefix("sha256:")?;
        (hex.len() == 64
            && hex
                .bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase()))
        .then(|| self.dir.join(hex))
    }

    /// Keeps a picture and says where it is and what it is.
    pub fn put(&self, bytes: &[u8]) -> Result<(String, &'static str), String> {
        let mut in_doubt = self.in_doubt();
        let kept = self.write(bytes)?;
        in_doubt.remove(&kept.0);
        Ok(kept)
    }

    /// Keeps a picture for a command the record is about to be told, so a
    /// client that hears of it finds it at once: whether it is new, and to
    /// be let go of again should the record refuse ([`Pictures::settle`]).
    /// Nothing here is ever swept, so one a refused command left would stay.
    pub fn put_for_now(&self, bytes: &[u8]) -> Result<bool, String> {
        let mut in_doubt = self.in_doubt();
        let (at, _) = Pictures::check(bytes)?;
        if !in_doubt.contains_key(&at) && self.path(&at).is_some_and(|path| path.exists()) {
            return Ok(false);
        }
        self.write(bytes)?;
        *in_doubt.entry(at).or_default() += 1;
        Ok(true)
    }

    /// The record's answer to a command a picture was kept for: taken, it
    /// stays; refused, it goes, unless another command took it or kept it
    /// meanwhile, or still waits on it.
    pub fn settle(&self, at: &str, taken: bool) {
        let mut in_doubt = self.in_doubt();
        let Some(waiting) = in_doubt.get_mut(at) else { return };
        *waiting = waiting.saturating_sub(1);
        if !taken && *waiting > 0 {
            return;
        }
        in_doubt.remove(at);
        if let (false, Some(path)) = (taken, self.path(at)) {
            let _ = std::fs::remove_file(path);
        }
    }

    fn in_doubt(&self) -> MutexGuard<'_, HashMap<String, usize>> {
        self.in_doubt.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn write(&self, bytes: &[u8]) -> Result<(String, &'static str), String> {
        let (at, kind) = Pictures::check(bytes)?;
        let path = self.path(&at).expect("a name of our own is well formed");
        if path.exists() {
            return Ok((at, kind));
        }
        std::fs::create_dir_all(&self.dir)
            .map_err(|err| format!("{}: {err}", self.dir.display()))?;
        // Written whole and then put in place, so a reader never sees half.
        let partial = self.dir.join(format!(".{}.partial", &at[7..]));
        std::fs::write(&partial, bytes)
            .map_err(|err| format!("the picture could not be kept: {err}"))?;
        std::fs::rename(&partial, &path)
            .map_err(|err| format!("the picture could not be kept: {err}"))?;
        Ok((at, kind))
    }

    /// Where a picture would be kept and what it is, keeping nothing:
    /// refused when it is not a picture or holds more than 1 MiB.
    pub fn check(bytes: &[u8]) -> Result<(String, &'static str), String> {
        if bytes.len() as u64 > PICTURE_MOST {
            return Err("a picture holds at most 1 MiB".into());
        }
        let Some(kind) = Pictures::kind_of(bytes) else {
            return Err("a picture is a PNG, a JPEG, a GIF or a WebP".into());
        };
        Ok((Pictures::at_of(bytes), kind))
    }

    /// A kept picture, or none when this hub keeps nothing there.
    pub fn get(&self, at: &str) -> Option<Picture> {
        let bytes = std::fs::read(self.path(at)?).ok()?;
        let media_type = Pictures::kind_of(&bytes)?;
        Some(Picture { media_type, bytes })
    }
}

const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// Bytes in standard base64, padded.
pub fn base64_encode(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let n = (u32::from(chunk[0]) << 16)
            | (u32::from(*chunk.get(1).unwrap_or(&0)) << 8)
            | u32::from(*chunk.get(2).unwrap_or(&0));
        for at in 0..4 {
            if at <= chunk.len() {
                out.push(ALPHABET[((n >> (18 - 6 * at)) & 63) as usize] as char);
            } else {
                out.push('=');
            }
        }
    }
    out
}

/// Standard base64, padded or not, with no other characters.
pub fn base64_decode(text: &str) -> Result<Vec<u8>, String> {
    let text = text.trim_end_matches('=');
    let mut out = Vec::with_capacity(text.len() * 3 / 4);
    let mut acc: u32 = 0;
    let mut bits = 0;
    for c in text.bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return Err("the picture's data is not base64".into()),
        };
        acc = (acc << 6) | u32::from(v);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
            acc &= (1 << bits) - 1;
        }
    }
    if bits >= 6 {
        return Err("the picture's data is not base64".into());
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The smallest PNG there is: one transparent pixel.
    pub const PIXEL: &[u8] = &[
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
        0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f,
        0x15, 0xc4, 0x89,
    ];

    #[test]
    fn a_picture_is_kept_once_under_its_hash_and_only_a_picture() {
        let dir = std::env::temp_dir().join(format!("pill-pictures-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let pictures = Pictures::new(dir.clone());
        let (at, kind) = pictures.put(PIXEL).unwrap();
        assert_eq!((at.len(), kind), (7 + 64, "image/png"));
        assert_eq!(pictures.put(PIXEL).unwrap().0, at);
        assert_eq!(pictures.get(&at).unwrap().bytes, PIXEL);
        assert_eq!(
            std::fs::read_dir(&dir).unwrap().count(),
            1,
            "kept once, nothing partial left"
        );
        assert_eq!(pictures.get("sha256:../../etc/passwd"), None);
        // Not a picture, whatever it says; nothing too large.
        assert!(pictures.put(b"<svg onload='alert(1)'/>").is_err());
        let mut large = PIXEL.to_vec();
        large.resize(PICTURE_MOST as usize + 1, 0);
        assert!(pictures.put(&large).is_err());
        for (bytes, kind) in [
            (&b"\xff\xd8\xff\xe0"[..], "image/jpeg"),
            (&b"GIF89a.."[..], "image/gif"),
            (&b"RIFF\x00\x00\x00\x00WEBPVP8 "[..], "image/webp"),
        ] {
            assert_eq!(Pictures::kind_of(bytes), Some(kind));
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A picture kept for a command the record then refuses goes again; one
    /// that was there, that another command took or kept, or that another
    /// still waits on, stays.
    #[test]
    fn a_picture_kept_for_now_goes_with_a_refusal_and_no_other_way() {
        let dir = std::env::temp_dir().join(format!("pill-pictures-doubt-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let pictures = Pictures::new(dir.clone());
        let at = Pictures::at_of(PIXEL);
        let there = || pictures.get(&at).is_some();
        // Refused: gone, by a clone of the store too (they share what is in doubt).
        assert!(pictures.clone().put_for_now(PIXEL).unwrap() && there());
        pictures.settle(&at, false);
        assert!(!there());
        // Two at once: the first refusal leaves it for the second, the last takes it.
        assert!(pictures.put_for_now(PIXEL).unwrap() && pictures.put_for_now(PIXEL).unwrap());
        pictures.settle(&at, false);
        assert!(there());
        pictures.settle(&at, false);
        assert!(!there());
        // Two at once, one taken: it stays whatever becomes of the other.
        assert!(pictures.put_for_now(PIXEL).unwrap() && pictures.put_for_now(PIXEL).unwrap());
        pictures.settle(&at, true);
        pictures.settle(&at, false);
        assert!(there());
        // There already: nothing new, and nothing to let go of.
        assert!(!pictures.put_for_now(PIXEL).unwrap());
        pictures.settle(&at, false);
        assert!(there());
        // Uploaded outright while a command waits on it: kept.
        std::fs::remove_dir_all(&dir).unwrap();
        assert!(pictures.put_for_now(PIXEL).unwrap());
        pictures.put(PIXEL).unwrap();
        pictures.settle(&at, false);
        assert!(there());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn base64_goes_both_ways() {
        for bytes in [
            &b""[..],
            b"f",
            b"fo",
            b"foo",
            b"foob",
            b"fooba",
            b"foobar",
            PIXEL,
        ] {
            let text = base64_encode(bytes);
            assert_eq!(base64_decode(&text).unwrap(), bytes, "{text}");
        }
        assert_eq!(base64_encode(b"foobar"), "Zm9vYmFy");
        assert_eq!(base64_encode(b"fo"), "Zm8=");
        assert!(base64_decode("Zm9v!").is_err());
        assert!(base64_decode("Z").is_err());
    }
}
