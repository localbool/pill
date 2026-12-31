//! The very libraries `pill-dictation-worker` may load on macOS, by their
//! SHA-256, compiled in.
//!
//! macOS lets this one program load a library signed by nobody it knows
//! (`com.apple.security.cs.disable-library-validation`): sherpa-onnx's are
//! signed ad hoc, by no team. Without a check of its own, anyone who can run
//! a program here could have this one, signed as Pill's, load any library.
//! So it takes the two files of the pinned release and no other, whatever
//! folder it is pointed at, and nothing (no argument, no variable) turns
//! that off.
//!
//! It is read, then loaded, by its path: a program of the same user's that
//! swaps the file in between is not kept out.
//!
//! Elsewhere there are no pins here: a program has no such right to abuse,
//! and the hub has checked the archive the libraries came in
//! (`pill_proto::dictation::resident_runner_catalog`).

use std::path::Path;

/// The libraries of one release archive.
#[derive(Debug)]
pub struct Pinned {
    /// As Rust names it: `x86_64` or `aarch64`.
    pub arch: &'static str,
    /// The archive they are in: the catalog's own pin (pill-hub's tests hold
    /// the two together, so one never moves without the other).
    pub archive_sha256: &'static str,
    /// Each file's name and SHA-256, in the order they are loaded: the C
    /// library last.
    pub files: [(&'static str, &'static str); 2],
}

/// `k2-fsa/sherpa-onnx` v2.0.3's `osx-*-shared-no-tts-lib` archives.
pub const MACOS: [Pinned; 2] = [
    Pinned {
        arch: "x86_64",
        archive_sha256: "cd652ba19061af79af4c475681ae2a204e413f529d1e696c1d9517ac23214c07",
        files: [
            ("libonnxruntime.dylib", "2bf27180c09e6fd3f407c9ab25205ebf1ff95f2d53bfa35e35409b5849e0ac70"),
            ("libsherpa-onnx-c-api.dylib", "9fd1c6b0ef0d6612b4e713a98e3d3da29de1083bb8d3f6c8b1937e5ac058395e"),
        ],
    },
    Pinned {
        arch: "aarch64",
        archive_sha256: "fb8854a17d2abd0704217da577a555a6b4b949f509f54f6e5386ded7c74b8818",
        files: [
            ("libonnxruntime.dylib", "3567d114f7299d559993e536d605a6f46d7bc9d2542004accc80ee9bf5457f0b"),
            ("libsherpa-onnx-c-api.dylib", "84d44a412dcbdbb9868f1253b6ef7f0e954e3e444d04d8be67c5e5ddc04e7636"),
        ],
    },
];

/// Whether the C library at `lib` and what it loads from its own folder are
/// `pinned`'s, each file's SHA-256 as `sha256` reads it.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))] // macOS's alone, tested everywhere
pub(crate) fn check(lib: &Path, pinned: &Pinned, sha256: impl Fn(&Path) -> std::io::Result<String>) -> Result<(), String> {
    let [_, (c_api, _)] = pinned.files;
    if lib.file_name().is_none_or(|name| name != c_api) {
        return Err(format!("{} is not a `{c_api}`", lib.display()));
    }
    for (name, want) in pinned.files {
        let file = lib.with_file_name(name);
        let got = sha256(&file).map_err(|err| format!("{} could not be read: {err}", file.display()))?;
        if got != want {
            return Err(format!("{} is not the file this program is pinned to (its SHA-256 is {got}): it is not loaded", file.display()));
        }
    }
    Ok(())
}

/// [`check`] for the Mac this is built for.
#[cfg(target_os = "macos")]
pub(crate) fn check_here(lib: &Path) -> Result<(), String> {
    let pinned = MACOS.iter().find(|pinned| pinned.arch == std::env::consts::ARCH).ok_or("no library is pinned for this Mac")?;
    check(lib, pinned, common_crypto::sha256)
}

/// The system's own SHA-256 (`CommonCrypto/CommonDigest.h`, in libSystem):
/// no crypto code of this program's.
#[cfg(target_os = "macos")]
mod common_crypto {
    use std::ffi::{c_int, c_void};
    use std::io::Read as _;
    use std::path::Path;

    /// `CC_SHA256_CTX`.
    #[repr(C)]
    struct Context {
        count: [u32; 2],
        hash: [u32; 8],
        wbuf: [u32; 16],
    }

    extern "C" {
        fn CC_SHA256_Init(context: *mut Context) -> c_int;
        fn CC_SHA256_Update(context: *mut Context, data: *const c_void, len: u32) -> c_int;
        fn CC_SHA256_Final(digest: *mut u8, context: *mut Context) -> c_int;
    }

    /// A file's SHA-256, in lowercase hex.
    pub fn sha256(path: &Path) -> std::io::Result<String> {
        let mut file = std::fs::File::open(path)?;
        let mut context = Context { count: [0; 2], hash: [0; 8], wbuf: [0; 16] };
        let mut buf = vec![0u8; 1 << 20];
        let mut digest = [0u8; 32];
        // SAFETY: a context of the header's own layout, begun before it is
        // used.
        unsafe { CC_SHA256_Init(&mut context) };
        loop {
            let n = file.read(&mut buf)?;
            if n == 0 {
                break;
            }
            // SAFETY: `n` bytes of `buf` were just read, at most 1 MiB.
            unsafe { CC_SHA256_Update(&mut context, buf.as_ptr().cast(), n as u32) };
        }
        // SAFETY: 32 bytes, as a SHA-256 is.
        unsafe { CC_SHA256_Final(digest.as_mut_ptr(), &mut context) };
        Ok(digest.iter().map(|byte| format!("{byte:02x}")).collect())
    }

    #[cfg(test)]
    #[test]
    fn it_is_sha_256() {
        let path = std::env::temp_dir().join(format!("pill-dictation-sha-{}", std::process::id()));
        for len in [0usize, 3, 64, (1 << 20) + 7] {
            let bytes: Vec<u8> = (0..len).map(|i| i as u8).collect();
            std::fs::write(&path, &bytes).unwrap();
            assert_eq!(sha256(&path).unwrap(), super::tests::sum(&bytes), "{len} bytes");
        }
        let _ = std::fs::remove_file(&path);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    pub(super) fn sum(bytes: &[u8]) -> String {
        use sha2::Digest as _;
        sha2::Sha256::digest(bytes).iter().map(|byte| format!("{byte:02x}")).collect()
    }

    /// Both files must be the pinned ones, the one the C library loads as
    /// much as itself; under another name, or missing, neither is taken.
    #[test]
    fn only_the_two_pinned_files_are_taken() {
        let dir = std::env::temp_dir().join(format!("pill-dictation-pins-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let (ort, c_api) = (dir.join("libonnxruntime.dylib"), dir.join("libsherpa-onnx-c-api.dylib"));
        let sums: [&'static str; 2] = [b"ort", b"api"].map(|bytes| &*sum(bytes).leak());
        let pinned = Pinned { arch: "any", archive_sha256: "", files: [("libonnxruntime.dylib", sums[0]), ("libsherpa-onnx-c-api.dylib", sums[1])] };
        let check = |lib: &Path| check(lib, &pinned, |path| Ok(sum(&std::fs::read(path)?)));
        std::fs::write(&c_api, "api").unwrap();
        assert!(check(&c_api).unwrap_err().contains("libonnxruntime.dylib could not be read"));
        std::fs::write(&ort, "ort").unwrap();
        assert_eq!(check(&c_api), Ok(()));
        for (file, was) in [(&ort, "ort"), (&c_api, "api")] {
            std::fs::write(file, "another").unwrap();
            let why = check(&c_api).unwrap_err();
            assert!(why.starts_with(&file.display().to_string()) && why.contains("not the file this program is pinned to"), "{why}");
            std::fs::write(file, was).unwrap();
        }
        let renamed = dir.join("libother.dylib");
        std::fs::write(&renamed, "api").unwrap();
        assert!(check(&renamed).unwrap_err().contains("is not a `libsherpa-onnx-c-api.dylib`"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn each_macs_pins_are_whole() {
        let hex = |sum: &str| sum.len() == 64 && sum.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
        assert_eq!(MACOS.each_ref().map(|pinned| pinned.arch), ["x86_64", "aarch64"]);
        for pinned in &MACOS {
            assert!(hex(pinned.archive_sha256) && pinned.files.iter().all(|(_, sum)| hex(sum)), "{pinned:?}");
        }
    }
}
