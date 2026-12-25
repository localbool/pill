//! Release archives beyond a plain tar: `.tar.gz`, `.tar.xz` and `.tar.zst`
//! streamed through their decoders and `.zip` read entry by entry, all into
//! the same `SafeExtractor`, and
//! `asset_pattern` placeholders filled in per platform (Wave A2-a follow-up,
//! `waves/active #11191`). Hostile archives (bombs, traversal, links out,
//! devices, duplicates, mismatched headers) never write outside their
//! folder and leave nothing behind.

// The tests that run programs or make links are Unix-only: elsewhere what
// only they use is unused.
#![cfg_attr(not(unix), allow(unused_imports, dead_code))]

use std::collections::BTreeMap;
use std::io::Write;
use std::path::{Path, PathBuf};

use pill_plugin::installer::{
    build_package_install_argv, check_install_spec, expand_asset_pattern, extract_verified_archive, extract_verified_archive_asset, resolve_extracted_asset, ArchiveFormat, ArchiveLimits, InstallError, InstallPlan, InstallSpec, InstallStrategy, PlatformTarget,
};

// ------------------------------------------------------------ helpers

struct TempDir(PathBuf);

impl TempDir {
    fn new(label: &str) -> Self {
        use std::sync::atomic::{AtomicU64, Ordering};
        static COUNT: AtomicU64 = AtomicU64::new(0);
        let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("pill-archives-{label}-{}-{nanos}-{}", std::process::id(), COUNT.fetch_add(1, Ordering::Relaxed)));
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn sha_hex(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    pill_plugin::hex(&Sha256::digest(bytes))
}

fn entries(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = match std::fs::read_dir(dir) {
        Ok(read) => read.map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned()).collect(),
        Err(_) => Vec::new(),
    };
    names.sort();
    names
}

const ID: &str = "dev.example.tool";
const VERSION: &str = "1.4.2";

fn version_dir(root: &Path) -> PathBuf {
    root.join(ID).join(VERSION)
}

fn unpack(root: &Path, archive: &[u8], limits: ArchiveLimits) -> Result<PathBuf, InstallError> {
    extract_verified_archive(root, ID, VERSION, "pkg", archive, &sha_hex(archive), limits)
}

fn unpack_asset(root: &Path, archive: &[u8], asset: &str) -> Result<(PathBuf, PathBuf), InstallError> {
    extract_verified_archive_asset(root, ID, VERSION, "pkg", archive, &sha_hex(archive), asset, ArchiveLimits::default())
}

/// Asserts `archive` is refused with `says` in the error, and leaves
/// nothing in the version's folder nor beside the install root.
fn refused(what: &str, archive: &[u8], limits: ArchiveLimits, says: &str) {
    let tmp = TempDir::new("refused");
    let root = tmp.path().join("installs");
    let err = match unpack(&root, archive, limits) {
        Ok(dest) => panic!("{what} was unpacked: {:?}", entries(&dest)),
        Err(err) => err,
    };
    assert!(err.to_string().contains(says), "{what}: expected {says:?} in {err}");
    assert!(entries(&version_dir(&root)).is_empty(), "{what}: left {:?}", entries(&version_dir(&root)));
    assert!(entries(tmp.path()).iter().all(|name| name == "installs"), "{what}: wrote beside the install root: {:?}", entries(tmp.path()));
}

// -------------------------------------------------------------- tar

/// A ustar header for one entry.
fn tar_header(name: &str, kind: u8, link: &str, mode: u32, size: usize) -> [u8; 512] {
    let mut header = [0u8; 512];
    let mut put = |at: usize, bytes: &[u8]| header[at..at + bytes.len()].copy_from_slice(bytes);
    assert!(name.len() <= 100 && link.len() <= 100);
    put(0, name.as_bytes());
    put(100, format!("{mode:07o}\0").as_bytes());
    put(108, b"0000000\0");
    put(116, b"0000000\0");
    put(124, format!("{size:011o}\0").as_bytes());
    put(136, b"00000000000\0");
    header[156] = kind;
    header[157..157 + link.len()].copy_from_slice(link.as_bytes());
    header[257..263].copy_from_slice(b"ustar\0");
    header[263..265].copy_from_slice(b"00");
    header[148..156].fill(b' ');
    let sum: u32 = header.iter().map(|b| u32::from(*b)).sum();
    header[148..156].copy_from_slice(format!("{sum:06o}\0 ").as_bytes());
    header
}

/// The entries of a tar, with no end-of-archive blocks.
fn tar_body(entries: &[(&str, u8, &str, u32, &[u8])]) -> Vec<u8> {
    let mut out = Vec::new();
    for (name, kind, link, mode, body) in entries {
        out.extend_from_slice(&tar_header(name, *kind, link, *mode, body.len()));
        out.extend_from_slice(body);
        out.resize(out.len().div_ceil(512) * 512, 0);
    }
    out
}

/// An uncompressed tar of (name, type, link target, mode, body), padded
/// to a 10 KiB record as tar writes it.
fn tar(entries: &[(&str, u8, &str, u32, &[u8])]) -> Vec<u8> {
    let mut out = tar_body(entries);
    out.extend_from_slice(&[0u8; 1024]);
    out.resize(out.len().div_ceil(10240) * 10240, 0);
    out
}

fn gzip(bytes: &[u8]) -> Vec<u8> {
    let mut encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
    encoder.write_all(bytes).unwrap();
    encoder.finish().unwrap()
}

/// `bytes` as one xz stream, as `xz -1` writes it.
fn xz(bytes: &[u8]) -> Vec<u8> {
    let mut writer = lzma_rust2::XzWriter::new(Vec::new(), lzma_rust2::XzOptions::with_preset(1)).unwrap();
    writer.write_all(bytes).unwrap();
    writer.finish().unwrap()
}

/// `bytes` as one zstd frame, as `zstd -1` writes it.
fn zst(bytes: &[u8]) -> Vec<u8> {
    ruzstd::encoding::compress_to_vec(bytes, ruzstd::encoding::CompressionLevel::Fastest)
}

/// A compressor: the bytes it is given, compressed.
type Compress = fn(&[u8]) -> Vec<u8>;

/// Every compression a tar is read through, by the name its errors carry.
const COMPRESSED: [(&str, Compress); 3] = [("gzip", gzip), ("xz", xz), ("zstd", zst)];

// -------------------------------------------------------------- zip

const UNIX: u8 = 3;
const DOS: u8 = 0;
const NTFS: u8 = 10;
const STORED: u16 = 0;
const DEFLATED: u16 = 8;

/// One zip entry, every field a hostile archive might set.
#[derive(Clone)]
struct Z {
    name: Vec<u8>,
    /// The local header's name, when it differs from the central one.
    local_name: Option<Vec<u8>>,
    system: u8,
    attributes: u32,
    method: u16,
    /// The local header's method, when it differs from the central one.
    local_method: Option<u16>,
    flags: u16,
    /// The local header's flags, when they differ from the central ones.
    local_flags: Option<u16>,
    data: Vec<u8>,
    /// The uncompressed size the headers claim, when it is not the truth.
    declared: Option<u32>,
    /// The compressed size both headers claim, when it is not the truth.
    packed_size: Option<u32>,
    crc: Option<u32>,
    local_extra: Vec<u8>,
    central_extra: Vec<u8>,
    /// Sizes in a ZIP64 extra field (0x0001) in both headers.
    zip64: bool,
    /// Listed in the central directory (else a local header hidden in the
    /// archive's bytes).
    listed: bool,
}

impl Z {
    fn new(name: &str, system: u8, attributes: u32, data: &[u8]) -> Self {
        Self {
            name: name.as_bytes().to_vec(),
            local_name: None,
            system,
            attributes,
            method: DEFLATED,
            local_method: None,
            flags: 0,
            local_flags: None,
            data: data.to_vec(),
            declared: None,
            packed_size: None,
            crc: None,
            local_extra: Vec::new(),
            central_extra: Vec::new(),
            zip64: false,
            listed: true,
        }
    }
    fn method(mut self, method: u16) -> Self {
        self.method = method;
        self
    }
}

/// A file made on Unix with `mode` (permission bits only).
fn zfile(name: &str, mode: u32, data: &[u8]) -> Z {
    Z::new(name, UNIX, (0o100_000 | mode) << 16, data)
}
fn zdir(name: &str) -> Z {
    Z::new(name, UNIX, (0o040_755 << 16) | 0x10, b"").method(STORED)
}
fn zlink(name: &str, target: &str) -> Z {
    Z::new(name, UNIX, 0o120_777 << 16, target.as_bytes()).method(STORED)
}
/// An entry made on Unix with this whole mode (file type and permissions).
fn zmode(name: &str, mode: u32, data: &[u8]) -> Z {
    Z::new(name, UNIX, mode << 16, data).method(STORED)
}

/// An Info-ZIP Unicode Path extra field (0x7075) for a header whose raw
/// name is `raw`.
fn unicode_path(raw: &[u8], path: &str) -> Vec<u8> {
    let mut field = 0x7075u16.to_le_bytes().to_vec();
    field.extend_from_slice(&((5 + path.len()) as u16).to_le_bytes());
    field.push(1);
    field.extend_from_slice(&crc32(raw).to_le_bytes());
    field.extend_from_slice(path.as_bytes());
    field
}

fn crc32(data: &[u8]) -> u32 {
    let mut crc = !0u32;
    for &byte in data {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            crc = if crc & 1 != 0 { (crc >> 1) ^ 0xEDB8_8320 } else { crc >> 1 };
        }
    }
    !crc
}

fn deflate(data: &[u8]) -> Vec<u8> {
    let mut encoder = flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::fast());
    encoder.write_all(data).unwrap();
    encoder.finish().unwrap()
}

/// The data descriptor flag: CRC-32 and sizes follow the data, not the
/// local header (Go's archive/zip and GoReleaser write zips so).
const DATA_DESCRIPTOR: u16 = 1 << 3;

fn zip(entries: &[Z]) -> Vec<u8> {
    let le16 = |out: &mut Vec<u8>, v: u16| out.extend_from_slice(&v.to_le_bytes());
    let le32 = |out: &mut Vec<u8>, v: u32| out.extend_from_slice(&v.to_le_bytes());
    let mut out = Vec::new();
    let mut central = Vec::new();
    let mut listed = 0u16;
    for entry in entries {
        let packed = if entry.method == DEFLATED { deflate(&entry.data) } else { entry.data.clone() };
        let crc = entry.crc.unwrap_or_else(|| crc32(&entry.data));
        let size = entry.declared.unwrap_or(entry.data.len() as u32);
        let packed_size = entry.packed_size.unwrap_or(packed.len() as u32);
        let offset = out.len() as u32;
        let local_name = entry.local_name.clone().unwrap_or_else(|| entry.name.clone());
        let local_flags = entry.local_flags.unwrap_or(entry.flags);
        let descriptor = local_flags & DATA_DESCRIPTOR != 0;
        let zip64_extra = |extra: &mut Vec<u8>| {
            if entry.zip64 {
                extra.extend_from_slice(&1u16.to_le_bytes());
                extra.extend_from_slice(&16u16.to_le_bytes());
                extra.extend_from_slice(&u64::from(size).to_le_bytes());
                extra.extend_from_slice(&u64::from(packed_size).to_le_bytes());
            }
        };
        let (header_size, header_packed) = if entry.zip64 { (u32::MAX, u32::MAX) } else { (size, packed_size) };
        let mut local_extra = Vec::new();
        zip64_extra(&mut local_extra);
        local_extra.extend_from_slice(&entry.local_extra);
        le32(&mut out, 0x0403_4b50);
        le16(&mut out, if entry.zip64 { 45 } else { 20 });
        le16(&mut out, local_flags);
        le16(&mut out, entry.local_method.unwrap_or(entry.method));
        le16(&mut out, 0);
        le16(&mut out, 0x21);
        if descriptor {
            le32(&mut out, 0);
            le32(&mut out, if entry.zip64 { u32::MAX } else { 0 });
            le32(&mut out, if entry.zip64 { u32::MAX } else { 0 });
        } else {
            le32(&mut out, crc);
            le32(&mut out, header_packed);
            le32(&mut out, header_size);
        }
        le16(&mut out, local_name.len() as u16);
        le16(&mut out, local_extra.len() as u16);
        out.extend_from_slice(&local_name);
        out.extend_from_slice(&local_extra);
        out.extend_from_slice(&packed);
        if descriptor {
            le32(&mut out, 0x0807_4b50);
            le32(&mut out, crc);
            le32(&mut out, packed_size);
            le32(&mut out, size);
        }
        if !entry.listed {
            continue;
        }
        listed += 1;
        let mut central_extra = Vec::new();
        zip64_extra(&mut central_extra);
        central_extra.extend_from_slice(&entry.central_extra);
        le32(&mut central, 0x0201_4b50);
        le16(&mut central, (u16::from(entry.system) << 8) | if entry.zip64 { 45 } else { 20 });
        le16(&mut central, if entry.zip64 { 45 } else { 20 });
        le16(&mut central, entry.flags);
        le16(&mut central, entry.method);
        le16(&mut central, 0);
        le16(&mut central, 0x21);
        le32(&mut central, crc);
        le32(&mut central, header_packed);
        le32(&mut central, header_size);
        le16(&mut central, entry.name.len() as u16);
        le16(&mut central, central_extra.len() as u16);
        le16(&mut central, 0);
        le16(&mut central, 0);
        le16(&mut central, 0);
        le32(&mut central, entry.attributes);
        le32(&mut central, offset);
        central.extend_from_slice(&entry.name);
        central.extend_from_slice(&central_extra);
    }
    let directory_offset = out.len() as u32;
    let directory_size = central.len() as u32;
    out.extend_from_slice(&central);
    le32(&mut out, 0x0605_4b50);
    le16(&mut out, 0);
    le16(&mut out, 0);
    le16(&mut out, listed);
    le16(&mut out, listed);
    le32(&mut out, directory_size);
    le32(&mut out, directory_offset);
    le16(&mut out, 0);
    out
}

// ------------------------------------------------------------ formats

#[test]
fn archives_are_told_apart_by_their_magic_numbers() {
    assert_eq!(ArchiveFormat::sniff(&tar(&[("f", b'0', "", 0o644, b"x")])).unwrap(), ArchiveFormat::Tar);
    assert_eq!(ArchiveFormat::sniff(&gzip(b"anything")).unwrap(), ArchiveFormat::TarGz);
    assert_eq!(ArchiveFormat::sniff(&xz(b"anything")).unwrap(), ArchiveFormat::TarXz);
    assert_eq!(ArchiveFormat::sniff(&zst(b"anything")).unwrap(), ArchiveFormat::TarZst);
    assert_eq!(ArchiveFormat::sniff(&[0xfd, b'7', b'z', b'X', b'Z', 0x00, 1, 2]).unwrap(), ArchiveFormat::TarXz);
    assert_eq!(ArchiveFormat::sniff(&[0x28, 0xb5, 0x2f, 0xfd, 0, 0]).unwrap(), ArchiveFormat::TarZst);
    assert_eq!(ArchiveFormat::sniff(&[0x50, 0x2a, 0x4d, 0x18, 0, 0, 0, 0]).unwrap(), ArchiveFormat::TarZst, "a skippable frame first, as pzstd writes");
    assert_eq!(ArchiveFormat::sniff(&[0x5f, 0x2a, 0x4d, 0x18, 0, 0, 0, 0]).unwrap(), ArchiveFormat::TarZst);
    assert_eq!(ArchiveFormat::sniff(&zip(&[zfile("f", 0o644, b"x")])).unwrap(), ArchiveFormat::Zip);
    for (bytes, what) in [(b"BZh91AY&SY".to_vec(), "a bzip2 stream"), (vec![b'7', b'z', 0xbc, 0xaf, 0x27, 0x1c, 0, 4], "a 7-Zip archive")] {
        let err = ArchiveFormat::sniff(&bytes).unwrap_err().to_string();
        assert!(err.contains(what) && err.contains("only tar, tar.gz, tar.xz, tar.zst and zip archives"), "{what}: {err}");
        refused(what, &bytes, ArchiveLimits::default(), "only tar, tar.gz, tar.xz, tar.zst and zip");
    }
    let err = ArchiveFormat::sniff(b"plain text").unwrap_err().to_string();
    assert!(err.contains("not an archive") && err.contains("only tar, tar.gz, tar.xz, tar.zst and zip"), "{err}");
}

#[test]
fn corrupt_or_cut_short_streams_say_which_format_failed() {
    // The very bytes the A1 suite checks, still named for their format.
    refused("a gzip header cut short", &[0x1f, 0x8b, 8, 0, 0, 0], ArchiveLimits::default(), "bad gzip");
    refused("a zip with no directory", b"PK\x03\x04rest", ArchiveLimits::default(), "bad zip");
    refused("plain text", b"plain text", ArchiveLimits::default(), "not an archive");

    let packed = gzip(&tar(&[("bin/tool", b'0', "", 0o755, b"#!binary")]));
    // The trailer (CRC-32, then length) cut short.
    refused("a gzip trailer cut short", &packed[..packed.len() - 4], ArchiveLimits::default(), "bad gzip");
    // The deflate stream cut in the middle.
    refused("a gzip body cut short", &packed[..packed.len() / 2], ArchiveLimits::default(), "bad gzip");
    // A wrong CRC-32: caught by reading the stream to its very end.
    let mut wrong_crc = packed.clone();
    let at = wrong_crc.len() - 8;
    wrong_crc[at] ^= 0xff;
    refused("a gzip CRC-32 that does not match", &wrong_crc, ArchiveLimits::default(), "bad gzip");
    let mut wrong_length = packed.clone();
    let at = wrong_length.len() - 1;
    wrong_length[at] ^= 0x01;
    refused("a gzip length that does not match", &wrong_length, ArchiveLimits::default(), "bad gzip");
    // Garbage after the gzip member, and a second member that is not padding.
    let mut garbage = packed.clone();
    garbage.extend_from_slice(b"trailing garbage");
    refused("garbage after the gzip", &garbage, ArchiveLimits::default(), "bad gzip");
    let mut smuggled = packed.clone();
    smuggled.extend_from_slice(&gzip(b"a second payload"));
    refused("a second gzip member after the tar", &smuggled, ArchiveLimits::default(), "bad gzip: data after the tar's end");
    // A gzip of something that is not a tar.
    refused("a gzip of plain text", &gzip(&[b'x'; 2048]), ArchiveLimits::default(), "bad tar");

    // A zip cut short, and a zip whose entry fails its CRC-32.
    let good = zip(&[zfile("bin/tool", 0o755, &[b'a'; 4096])]);
    refused("a zip cut short", &good[..good.len() - 30], ArchiveLimits::default(), "bad zip");
    let mut wrong = zfile("bin/tool", 0o755, &[b'a'; 4096]);
    wrong.crc = Some(0x1234_5678);
    refused("a zip entry with a wrong CRC-32", &zip(&[wrong.clone()]), ArchiveLimits::default(), "bad zip");
    refused("a stored zip entry with a wrong CRC-32", &zip(&[wrong.method(STORED)]), ArchiveLimits::default(), "bad zip");
}

// ------------------------------------------------------------ tar.gz

#[cfg(unix)]
#[test]
fn a_tar_gz_unpacks_like_its_tar() {
    use std::os::unix::fs::PermissionsExt;
    let tar = tar(&[
        ("./", b'5', "", 0o755, b""),
        ("tool-1.4.2/", b'5', "", 0o755, b""),
        ("tool-1.4.2/bin/tool", b'0', "", 0o4755, b"#!binary"),
        ("tool-1.4.2/README.md", b'0', "", 0o644, b"read me"),
        ("tool-1.4.2/tool", b'2', "bin/tool", 0o777, b""),
        ("tool-1.4.2/copy", b'1', "tool-1.4.2/bin/tool", 0o755, b""),
    ]);

    let tmp = TempDir::new("targz");
    let root = tmp.path().join("installs");
    let dest = unpack(&root, &gzip(&tar), ArchiveLimits::default()).unwrap();
    assert_eq!(dest, version_dir(&root).join("pkg"));
    assert_eq!(entries(&version_dir(&root)), vec!["pkg".to_string()], "no staging folder is left");
    let pkg = dest.join("tool-1.4.2");
    assert_eq!(std::fs::read(pkg.join("bin/tool")).unwrap(), b"#!binary");
    assert_eq!(std::fs::metadata(pkg.join("bin/tool")).unwrap().permissions().mode() & 0o7777, 0o755, "setuid is never kept");
    assert_eq!(std::fs::metadata(pkg.join("README.md")).unwrap().permissions().mode() & 0o777, 0o644);
    assert_eq!(std::fs::read(pkg.join("tool")).unwrap(), b"#!binary", "a link inside the archive");
    assert!(std::fs::symlink_metadata(pkg.join("copy")).unwrap().file_type().is_file(), "a hard link is copied");
}

#[test]
fn a_tar_gz_of_several_gzip_members_is_one_tar() {
    let tar = tar(&[("a", b'0', "", 0o644, &[b'a'; 3000]), ("b", b'0', "", 0o644, b"second")]);
    // Split mid-entry: the tar runs on from one member into the next.
    let mut packed = gzip(&tar[..1700]);
    packed.extend_from_slice(&gzip(&tar[1700..5000]));
    packed.extend_from_slice(&gzip(&tar[5000..]));
    let tmp = TempDir::new("multigz");
    let dest = unpack(tmp.path(), &packed, ArchiveLimits::default()).unwrap();
    assert_eq!(std::fs::read(dest.join("a")).unwrap(), vec![b'a'; 3000]);
    assert_eq!(std::fs::read(dest.join("b")).unwrap(), b"second");
    // A tar with no end-of-archive blocks ends with its gzip stream.
    let tmp = TempDir::new("noend");
    let dest = unpack(tmp.path(), &gzip(&tar_body(&[("only", b'0', "", 0o644, b"x")])), ArchiveLimits::default()).unwrap();
    assert_eq!(entries(&dest), vec!["only".to_string()]);
}

#[test]
fn gzip_xz_and_zstd_bombs_stop_before_they_inflate() {
    for (name, compress) in COMPRESSED {
        bombs_stop_before_they_inflate(name, compress);
    }
}

/// Every bomb refused before it is unpacked, compressed by `gzip`: here
/// whichever of gzip, xz and zstd is under test, named `name`.
fn bombs_stop_before_they_inflate(name: &str, gzip: Compress) {
    let refused = |what: &str, archive: &[u8], limits: ArchiveLimits, says: &str| refused(&format!("{name}: {what}"), archive, limits, says);
    let limits = ArchiveLimits { max_total_bytes: 1 << 20, max_entry_bytes: 1 << 20, max_entries: 8 };
    // One entry that claims (and holds) more than the limits: refused on
    // its claim, before its body is inflated.
    let zeros = vec![0u8; 8 << 20];
    let mut big = tar_header("big", b'0', "", 0o644, zeros.len()).to_vec();
    big.extend_from_slice(&zeros);
    big.extend_from_slice(&[0u8; 1024]);
    refused("a large entry", &gzip(&big), limits, "more than its limits");
    // Entries within the per-entry bound, too much in all.
    let half = vec![b'z'; 700 << 10];
    refused("too much in all", &gzip(&tar(&[("a", b'0', "", 0o644, &half), ("b", b'0', "", 0o644, &half)])), limits, "more than its limits");
    // Headers on headers: too many entries.
    let names: Vec<String> = (0..64).map(|i| format!("d{i}/")).collect();
    let dirs: Vec<(&str, u8, &str, u32, &[u8])> = names.iter().map(|name| (name.as_str(), b'5', "", 0o755, &b""[..])).collect();
    refused("a flood of headers", &gzip(&tar(&dirs)), limits, "more than 8 entries");
    // A folder that claims to hold 32 MiB: read past, never unpacked, but
    // the stream still stops once it runs past the bound.
    let mut stuffed = tar_header("d/", b'5', "", 0o755, 32 << 20).to_vec();
    stuffed.resize(stuffed.len() + (32 << 20), 0);
    stuffed.extend_from_slice(&[0u8; 1024]);
    refused("a folder stuffed with zeros", &gzip(&stuffed), limits, "the tar in it runs past");
    // Zero blocks after the end of the tar, megabytes of them.
    let mut padded = tar(&[("f", b'0', "", 0o644, b"x")]);
    padded.resize(padded.len() + (4 << 20), 0);
    refused("a flood of zero padding", &gzip(&padded), limits, "bytes of padding after the tar's end");
    // Metadata headers chained without an entry.
    let chain: Vec<(&str, u8, &str, u32, &[u8])> = (0..6).map(|_| ("././@PaxHeader", b'g', "", 0o644, &b"9 a=bcde\n"[..])).chain([("f", b'0', "", 0o644, &b"x"[..])]).collect();
    refused("a chain of pax headers", &gzip(&tar(&chain)), limits, "in a row");
    // Metadata headers, each within bounds, too much of them in all.
    let pax = vec![b'\n'; 1 << 20];
    let mut heavy = Vec::new();
    for i in 0..17 {
        heavy.extend(tar_body(&[("././@PaxHeader", b'g', "", 0o644, &pax), (&format!("f{i}"), b'0', "", 0o644, b"x")]));
    }
    heavy.extend_from_slice(&[0u8; 1024]);
    refused("heavy pax headers", &gzip(&heavy), ArchiveLimits::default(), "bytes of pax and long-name headers");
}

#[cfg(unix)]
#[test]
fn hostile_compressed_tars_never_write_outside_their_folder() {
    let cases: Vec<(&str, Vec<u8>, &str)> = vec![
        ("parent", tar(&[("../evil", b'0', "", 0o644, b"x")]), "\"../evil\" would leave its folder"),
        ("absolute", tar(&[("/etc/passwd", b'0', "", 0o644, b"x")]), "\"/etc/passwd\" would leave its folder"),
        ("link up", tar(&[("l", b'2', "../../../victim", 0o777, b"")]), "l -> ../../../victim\" would leave its folder"),
        ("link chain", tar(&[("a/", b'5', "", 0o755, b""), ("a/b/", b'5', "", 0o755, b""), ("a/b/up", b'2', "../..", 0o777, b""), ("x", b'2', "a/b/up/..", 0o777, b"")]), "is a link out of the archive"),
        ("write through a link", tar(&[("sub/", b'5', "", 0o755, b""), ("d", b'2', "sub", 0o777, b""), ("d/f", b'0', "", 0o644, b"x")]), "d is a link or a file, not a folder"),
        ("fifo", tar(&[("pipe", b'6', "", 0o644, b"")]), "pipe is a FIFO"),
    ];
    for (name, compress) in COMPRESSED {
        for (what, archive, says) in &cases {
            refused(&format!("{name}: {what}"), &compress(archive), ArchiveLimits::default(), says);
        }
    }
}

// ------------------------------------------------- tar.xz and tar.zst

/// A `.tar.xz` (Linear's, Typst's, ImageMagick's) and a `.tar.zst`
/// (Lean's, Baku's on Linux) unpack exactly as their tar does: modes,
/// links inside the archive, hard links copied, setuid dropped.
#[cfg(unix)]
#[test]
fn a_tar_xz_and_a_tar_zst_unpack_like_their_tar() {
    use std::os::unix::fs::PermissionsExt;
    let tar = tar(&[
        ("./", b'5', "", 0o755, b""),
        ("tool-1.4.2/", b'5', "", 0o755, b""),
        ("tool-1.4.2/bin/tool", b'0', "", 0o4755, b"#!binary"),
        ("tool-1.4.2/README.md", b'0', "", 0o644, b"read me"),
        ("tool-1.4.2/tool", b'2', "bin/tool", 0o777, b""),
        ("tool-1.4.2/copy", b'1', "tool-1.4.2/bin/tool", 0o755, b""),
    ]);
    for (name, compress) in [("xz", xz as Compress), ("zstd", zst)] {
        let tmp = TempDir::new(name);
        let root = tmp.path().join("installs");
        let dest = unpack(&root, &compress(&tar), ArchiveLimits::default()).unwrap();
        assert_eq!(entries(&version_dir(&root)), vec!["pkg".to_string()], "{name}: no staging folder is left");
        let pkg = dest.join("tool-1.4.2");
        assert_eq!(std::fs::read(pkg.join("bin/tool")).unwrap(), b"#!binary", "{name}");
        assert_eq!(std::fs::metadata(pkg.join("bin/tool")).unwrap().permissions().mode() & 0o7777, 0o755, "{name}: setuid is never kept");
        assert_eq!(std::fs::metadata(pkg.join("README.md")).unwrap().permissions().mode() & 0o777, 0o644, "{name}");
        assert_eq!(std::fs::read(pkg.join("tool")).unwrap(), b"#!binary", "{name}: a link inside the archive");
        assert!(std::fs::symlink_metadata(pkg.join("copy")).unwrap().file_type().is_file(), "{name}: a hard link is copied");

        // The program found by its pinned path, made runnable.
        let tmp = TempDir::new(name);
        let (extracted, asset) = unpack_asset(tmp.path(), &compress(&tar), "tool-1.4.2/tool").unwrap();
        assert_eq!(asset, extracted.join("tool-1.4.2/tool"), "{name}");
        assert_eq!(std::fs::read(&asset).unwrap(), b"#!binary", "{name}");
        // A pinned path the archive does not hold changes nothing.
        let tmp = TempDir::new(name);
        let err = unpack_asset(tmp.path(), &compress(&tar), "tool-1.4.2/bin/nope").unwrap_err();
        assert!(err.to_string().contains("holds no"), "{name}: {err}");
        assert!(entries(&version_dir(tmp.path())).is_empty(), "{name}: {:?}", entries(&version_dir(tmp.path())));
    }
}

/// Several xz streams, and several zstd frames with skippable frames
/// before and between them, read as one tar, as `xz -d` and `zstd -d`
/// read them.
#[test]
fn several_xz_streams_and_zstd_frames_are_one_tar() {
    let tar = tar(&[("a", b'0', "", 0o644, &[b'a'; 3000]), ("b", b'0', "", 0o644, b"second")]);
    let skippable = [&0x184d_2a5fu32.to_le_bytes()[..], &3u32.to_le_bytes(), b"sig"].concat();
    let xzs = [xz(&tar[..1700]), xz(&tar[1700..5000]), xz(&tar[5000..])].concat();
    let zsts = [skippable.clone(), zst(&tar[..1700]), skippable.clone(), zst(&tar[1700..5000]), zst(&tar[5000..]), skippable].concat();
    for (name, packed) in [("xz", xzs), ("zstd", zsts)] {
        let tmp = TempDir::new(name);
        let dest = unpack(tmp.path(), &packed, ArchiveLimits::default()).unwrap();
        assert_eq!(std::fs::read(dest.join("a")).unwrap(), vec![b'a'; 3000], "{name}");
        assert_eq!(std::fs::read(dest.join("b")).unwrap(), b"second", "{name}");
    }
    // A tar with no end-of-archive blocks ends with its stream.
    for (name, compress) in COMPRESSED {
        let tmp = TempDir::new(name);
        let dest = unpack(tmp.path(), &compress(&tar_body(&[("only", b'0', "", 0o644, b"x")])), ArchiveLimits::default()).unwrap();
        assert_eq!(entries(&dest), vec!["only".to_string()], "{name}");
    }
}

/// A corrupt or cut-short `.tar.xz` or `.tar.zst` is refused, named for
/// its format, and leaves nothing behind; so is anything after the tar
/// but zero padding, and a stream that asks for more memory to decode than
/// the caps allow.
#[test]
fn corrupt_xz_and_zstd_streams_say_which_format_failed() {
    let limits = ArchiveLimits::default();
    let packed = tar(&[("bin/tool", b'0', "", 0o755, &[b'q'; 4096])]);
    for (name, compress) in [("xz", xz as Compress), ("zstd", zst)] {
        let good = compress(&packed);
        let bad = format!("bad {name}");
        refused(&format!("{name}: cut in half"), &good[..good.len() / 2], limits, &bad);
        refused(&format!("{name}: its last bytes cut"), &good[..good.len() - 3], limits, &bad);
        refused(&format!("{name}: the magic number alone"), &good[..6], limits, &bad);
        let garbage = [good.clone(), b"trailing garbage".to_vec()].concat();
        refused(&format!("{name}: garbage after the stream"), &garbage, limits, &bad);
        let smuggled = [good.clone(), compress(b"a second payload")].concat();
        refused(&format!("{name}: a second stream after the tar"), &smuggled, limits, &format!("bad {name}: data after the tar's end"));
        refused(&format!("{name}: a stream of plain text"), &compress(&[b'x'; 2048]), limits, "bad tar");
    }
    // xz: a byte of its block's check or its index flipped.
    let mut wrong_check = xz(&packed);
    let at = wrong_check.len() - 12 - 8 - 1;
    wrong_check[at] ^= 0xff;
    refused("xz: a broken check", &wrong_check, limits, "bad xz");
    // zstd: a skippable frame running past the end, a frame asking for a
    // 1 GiB window (window descriptor exponent 20) refused before it is
    // decoded.
    let runs_past = [zst(&packed), [&0x184d_2a50u32.to_le_bytes()[..], &64u32.to_le_bytes(), b"short"].concat()].concat();
    refused("zstd: a skippable frame cut short", &runs_past, limits, "bad zstd");
    let greedy = [&[0x28, 0xb5, 0x2f, 0xfd, 0x00, 20 << 3][..], &[0x01, 0x00, 0x00]].concat();
    refused("zstd: a 1 GiB window", &greedy, limits, "window");
}

// ---------------------------------------------------------------- zip

#[cfg(unix)]
#[test]
fn a_zip_unpacks_stored_and_deflated_entries() {
    use std::os::unix::fs::PermissionsExt;
    let archive = zip(&[
        zdir("tool/"),
        zdir("tool/bin/"),
        zfile("tool/bin/tool", 0o4755, b"#!binary deflated").method(DEFLATED),
        zfile("tool/README.md", 0o644, b"stored read me").method(STORED),
        zlink("tool/tool", "bin/tool"),
        zlink("tool/up", "../tool/README.md"),
        zfile("tool/empty", 0o644, b""),
    ]);
    let tmp = TempDir::new("zip");
    let root = tmp.path().join("installs");
    let dest = unpack(&root, &archive, ArchiveLimits::default()).unwrap();
    assert_eq!(entries(&version_dir(&root)), vec!["pkg".to_string()], "no staging folder is left");
    let pkg = dest.join("tool");
    assert_eq!(std::fs::read(pkg.join("bin/tool")).unwrap(), b"#!binary deflated");
    assert_eq!(std::fs::metadata(pkg.join("bin/tool")).unwrap().permissions().mode() & 0o7777, 0o755, "setuid is never kept");
    assert_eq!(std::fs::read(pkg.join("README.md")).unwrap(), b"stored read me");
    assert_eq!(std::fs::metadata(pkg.join("README.md")).unwrap().permissions().mode() & 0o777, 0o644);
    assert!(std::fs::symlink_metadata(pkg.join("tool")).unwrap().file_type().is_symlink());
    assert_eq!(std::fs::read(pkg.join("tool")).unwrap(), b"#!binary deflated", "a link inside the archive");
    assert_eq!(std::fs::read(pkg.join("up")).unwrap(), b"stored read me");
    assert_eq!(std::fs::read(pkg.join("empty")).unwrap(), b"");
    // An empty zip is an empty folder.
    let tmp = TempDir::new("emptyzip");
    assert!(entries(&unpack(tmp.path(), &zip(&[]), ArchiveLimits::default()).unwrap()).is_empty());
}

#[cfg(unix)]
#[test]
fn a_zip_made_on_windows_unpacks_and_its_program_is_made_executable() {
    use std::os::unix::fs::PermissionsExt;
    // MS-DOS attributes only: 0x10 a folder, 0x20 "archive", no Unix mode.
    let archive = zip(&[
        Z::new("pandoc-3.14/", DOS, 0x10, b"").method(STORED),
        Z::new("pandoc-3.14/bin/", DOS, 0x10, b"").method(STORED),
        Z::new("pandoc-3.14/bin/pandoc", DOS, 0x20, b"#!pandoc"),
        Z::new("pandoc-3.14/COPYING", DOS, 0, b"GPL"),
        // A folder with no trailing slash, known by its attribute alone.
        Z::new("pandoc-3.14/data", DOS, 0x10, b"").method(STORED),
    ]);
    let tmp = TempDir::new("doszip");
    let root = tmp.path().join("installs");
    let dest = unpack(&root, &archive, ArchiveLimits::default()).unwrap();
    let program = dest.join("pandoc-3.14/bin/pandoc");
    assert_eq!(std::fs::metadata(&program).unwrap().permissions().mode() & 0o777, 0o644, "no Unix mode: not executable");
    assert!(dest.join("pandoc-3.14/data").is_dir());
    let pattern = expand_asset_pattern("pandoc-{version}/bin/pandoc", PlatformTarget::DarwinArm64, "3.14").unwrap();
    let (extracted, asset) = extract_verified_archive_asset(&root, ID, VERSION, "pkg", &archive, &sha_hex(&archive), pattern.to_str().unwrap(), ArchiveLimits::default()).unwrap();
    assert_eq!(extracted, dest);
    assert_eq!(asset, dest.join("pandoc-3.14/bin/pandoc"));
    assert_eq!(std::fs::metadata(&asset).unwrap().permissions().mode() & 0o777, 0o755, "the program is made executable");
    assert_eq!(std::fs::metadata(dest.join("pandoc-3.14/COPYING")).unwrap().permissions().mode() & 0o777, 0o644, "nothing else is");
}

#[test]
fn zip_bombs_stop_on_what_they_claim_and_on_what_they_inflate_to() {
    let limits = ArchiveLimits { max_total_bytes: 1 << 20, max_entry_bytes: 600 << 10, max_entries: 4 };
    // Declared sizes, checked before a byte is inflated.
    refused("one entry declared too large", &zip(&[zfile("big", 0o644, &vec![0u8; 700 << 10])]), limits, "more than its limits");
    let part = vec![0u8; 500 << 10];
    refused("too large in all, as declared", &zip(&[zfile("a", 0o644, &part), zfile("b", 0o644, &part), zfile("c", 0o644, &part)]), limits, "more than its limits");
    // A size the headers understate: 8 MiB of zeros declared as 10 bytes,
    // caught on the inflated bytes themselves.
    let mut liar = zfile("liar", 0o644, &vec![0u8; 8 << 20]);
    liar.declared = Some(10);
    refused("a spoofed size", &zip(&[liar]), limits, "bad zip");
    // Too many entries, counted before any is read.
    let many: Vec<Z> = (0..5).map(|i| zfile(&format!("f{i}"), 0o644, b"x")).collect();
    refused("too many entries", &zip(&many), limits, "more than 4 entries");
    // Within the limits: fine.
    let tmp = TempDir::new("zipfits");
    assert!(unpack(tmp.path(), &zip(&[zfile("a", 0o644, &part), zfile("b", 0o644, &part[..100])]), limits).is_ok());
}

#[test]
fn a_zip_whose_two_headers_name_an_entry_differently_is_refused() {
    let mut sneaky = zfile("innocent", 0o644, b"x");
    sneaky.local_name = Some(b"../evil".to_vec());
    refused("local name climbs out", &zip(&[sneaky]), ArchiveLimits::default(), "Local file header filename mismatch");
    let mut swapped = zfile("bin/tool", 0o755, b"x");
    swapped.local_name = Some(b"bin/tooL".to_vec());
    refused("local name differs in case", &zip(&[swapped]), ArchiveLimits::default(), "Local file header filename mismatch");
}

#[cfg(unix)]
#[test]
fn hostile_zips_never_write_outside_their_folder() {
    let outside = TempDir::new("victim");
    std::fs::write(outside.path().join("keep"), "untouched").unwrap();
    let mut not_utf8 = zfile("x", 0o644, b"x");
    not_utf8.name = vec![b'a', 0xff, b'b'];
    let cases: Vec<(&str, Vec<u8>, &str)> = vec![
        ("parent", zip(&[zfile("../evil", 0o644, b"x")]), "would leave its folder"),
        ("nested parent", zip(&[zfile("a/../../evil", 0o644, b"x")]), "would leave its folder"),
        ("absolute", zip(&[zfile("/etc/passwd", 0o644, b"x")]), "would leave its folder"),
        ("drive", zip(&[zfile("C:/evil", 0o644, b"x")]), "would leave its folder"),
        ("backslash", zip(&[zfile("..\\evil", 0o644, b"x")]), "would leave its folder"),
        ("windows device", zip(&[zfile("CON", 0o644, b"x")]), "would leave its folder"),
        ("windows device with an extension", zip(&[zfile("bin/nul.txt", 0o644, b"x")]), "would leave its folder"),
        ("a NUL in the name", zip(&[zfile("a\0b", 0o644, b"x")]), "would leave its folder"),
        ("an empty name", zip(&[zfile("", 0o644, b"x")]), "would leave its folder"),
        ("not UTF-8", zip(&[not_utf8]), "not a UTF-8 name"),
        // Links, as Unix zips mark them in their external attributes.
        ("link up", zip(&[zlink("l", "../../../victim")]), "would leave its folder"),
        ("absolute link", zip(&[zlink("l", "/etc/passwd")]), "would leave its folder"),
        ("link chain", zip(&[zdir("a/"), zdir("a/b/"), zlink("a/b/up", "../.."), zlink("x", "a/b/up/..")]), "link out of the archive"),
        ("write through a link", zip(&[zdir("sub/"), zlink("d", "sub"), zfile("d/f", 0o644, b"x")]), "is a link or a file"),
        ("link to nothing", zip(&[zlink("l", "missing")]), "link out of the archive"),
        ("an empty link", zip(&[zlink("l", "")]), "target is empty"),
        ("a long link", zip(&[zlink("l", &"a/".repeat(2100))]), "over 4096 bytes"),
        ("a NUL in a link", zip(&[zlink("l", "a\0b")]), "holds a NUL"),
        ("a link named like a folder", zip(&[zlink("l/", "x")]), "named like a folder"),
        // Special files, by their Unix file type.
        ("fifo", zip(&[zmode("pipe", 0o010_644, b"")]), "is a FIFO"),
        ("char device", zip(&[zmode("tty", 0o020_644, b"")]), "is a character device"),
        ("block device", zip(&[zmode("disk", 0o060_644, b"")]), "is a block device"),
        ("socket", zip(&[zmode("sock", 0o140_755, b"")]), "is a socket"),
        ("unknown type", zip(&[zmode("odd", 0o150_644, b"")]), "unknown type"),
        // Duplicates, as written and once normalized.
        ("duplicate file", zip(&[zfile("f", 0o644, b"1"), zfile("f", 0o644, b"2")]), "same name"),
        ("duplicate once normalized", zip(&[zfile("f", 0o644, b"1"), zfile("./f", 0o644, b"2")]), "twice"),
        ("duplicate folder", zip(&[zdir("d/"), zdir("./d/")]), "twice"),
        ("duplicate link", zip(&[zfile("t", 0o644, b"x"), zlink("l", "t"), zlink("./l", "t")]), "twice"),
        ("file then folder", zip(&[zfile("d", 0o644, b"1"), zdir("d/")]), "twice"),
        ("folder then file", zip(&[zdir("d/"), zfile("d", 0o644, b"1")]), "twice"),
        ("file under a file", zip(&[zfile("f", 0o644, b"1"), zfile("f/g", 0o644, b"2")]), "is a link or a file"),
        // A folder that holds bytes.
        ("folder with a payload", zip(&[Z::new("d/", UNIX, 0o040_755 << 16, b"payload").method(STORED)]), "folder that holds bytes"),
        ("folder by attribute with a payload", zip(&[Z::new("d", DOS, 0x10, b"payload")]), "folder that holds bytes"),
    ];
    for (what, archive, says) in cases {
        refused(what, &archive, ArchiveLimits::default(), says);
    }
    assert_eq!(std::fs::read_to_string(outside.path().join("keep")).unwrap(), "untouched");
    assert_eq!(entries(outside.path()), vec!["keep".to_string()]);
}

#[test]
fn encrypted_and_unusually_compressed_zip_entries_are_refused() {
    let mut encrypted = zfile("secret", 0o644, b"x").method(STORED);
    encrypted.flags = 1;
    refused("an encrypted entry", &zip(&[encrypted]), ArchiveLimits::default(), "is encrypted");
    for (method, what) in [(12u16, "bzip2"), (14, "lzma"), (93, "zstd"), (9, "deflate64"), (1, "shrink")] {
        refused(what, &zip(&[zfile("packed", 0o644, b"x").method(method)]), ArchiveLimits::default(), "only stored and deflated entries");
    }
}

// --------------------------------------------------------- asset_pattern

#[test]
fn platforms_name_their_os_and_cpu_as_release_assets_do() {
    let expect = [
        (PlatformTarget::DarwinArm64, "darwin", "arm64"),
        (PlatformTarget::DarwinX86_64, "darwin", "amd64"),
        (PlatformTarget::LinuxX86_64, "linux", "amd64"),
        (PlatformTarget::LinuxArm64, "linux", "arm64"),
        (PlatformTarget::WindowsX86_64, "windows", "amd64"),
    ];
    for (target, os, arch) in expect {
        assert_eq!((target.os(), target.arch()), (os, arch), "{target}");
    }
}

#[test]
fn asset_patterns_fill_in_their_placeholders() {
    let fill = |pattern: &str, target, version: &str| expand_asset_pattern(pattern, target, version).map(|path| path.to_string_lossy().replace('\\', "/"));
    // Helm: `darwin-arm64/helm`.
    assert_eq!(fill("{os}-{arch}/helm", PlatformTarget::DarwinArm64, "v3.16.2").unwrap(), "darwin-arm64/helm");
    assert_eq!(fill("{os}-{arch}/helm", PlatformTarget::LinuxX86_64, "v3.16.2").unwrap(), "linux-amd64/helm");
    // `{goarch}` names the same Go-style CPU for a pattern that wants to say so.
    assert_eq!(fill("{os}-{goarch}/helm", PlatformTarget::DarwinX86_64, "v4.3.3").unwrap(), "darwin-amd64/helm");
    assert_eq!(fill("{os}-{goarch}/helm", PlatformTarget::LinuxArm64, "v4.3.3").unwrap(), "linux-arm64/helm");
    // rclone: the version as pinned, then the platform.
    assert_eq!(fill("rclone-{version}-{os}-{arch}/rclone", PlatformTarget::LinuxArm64, "v1.68.2").unwrap(), "rclone-v1.68.2-linux-arm64/rclone");
    // pandoc: the version alone.
    assert_eq!(fill("pandoc-{version}/bin/pandoc", PlatformTarget::LinuxX86_64, "3.14").unwrap(), "pandoc-3.14/bin/pandoc");
    // pill's own platform name.
    assert_eq!(fill("dist/{platform}/tool", PlatformTarget::WindowsX86_64, "1.0.0").unwrap(), "dist/windows_x86_64/tool");
    // No placeholder: itself.
    assert_eq!(fill("stripe", PlatformTarget::DarwinArm64, "1.21.0").unwrap(), "stripe");
    assert_eq!(fill("./bin/tool", PlatformTarget::DarwinArm64, "1.21.0").unwrap(), "bin/tool");

    for pattern in ["{target}/tool", "{os", "os}/tool", "{}/tool", "{{os}}/tool", "{os{arch}}/tool", "{OS}/tool", "{ os }/tool", "{GOARCH}/tool", "{go{arch}}/tool"] {
        let err = expand_asset_pattern(pattern, PlatformTarget::DarwinArm64, "1.0.0").unwrap_err();
        assert!(matches!(err, InstallError::Invalid(_)), "{pattern}: {err}");
    }
    // Filled in, still a plain path inside the archive.
    for (pattern, version) in [("tool-{os}.", "1.0.0"), ("{version}/../x", "1.0.0"), ("/{os}/tool", "1.0.0"), ("-{os}", "1.0.0")] {
        assert!(expand_asset_pattern(pattern, PlatformTarget::DarwinArm64, version).is_err(), "{pattern}");
    }
    // Never with an unpinned version.
    for version in ["latest", "^1.2.3", "1.x", "../1"] {
        assert!(matches!(expand_asset_pattern("tool-{version}/tool", PlatformTarget::DarwinArm64, version), Err(InstallError::Unpinned(_))), "{version}");
    }
}

fn github_spec(asset_pattern: Option<&str>) -> InstallSpec {
    let targets = [PlatformTarget::DarwinArm64, PlatformTarget::LinuxX86_64, PlatformTarget::WindowsX86_64];
    let sha256: BTreeMap<_, _> = targets.iter().map(|target| (*target, "a".repeat(64))).collect();
    let download_urls: BTreeMap<_, _> = targets.iter().map(|target| (*target, format!("https://github.com/helm/helm/releases/download/v3.16.2/helm-{target}.tar.gz"))).collect();
    InstallSpec { strategy: InstallStrategy::GithubRelease, version: Some("v3.16.2".into()), sha256, download_urls, package_spec: None, asset_pattern: asset_pattern.map(str::to_string), asset_patterns: BTreeMap::new(), no_auto_update: true, allow_scripts: false, constraints: Vec::new(), with: Vec::new(), git_url: None, git_rev: None, max_download_bytes: None, max_unpacked_bytes: None, python: None }
}

#[test]
fn a_download_plan_carries_the_asset_path_for_its_platform() {
    let plan = |pattern: &str, target| match build_package_install_argv(&github_spec(Some(pattern)), target, Path::new("/opt/pill/installs/dev.example.helm/v3.16.2")).unwrap() {
        InstallPlan::Download { asset_pattern, .. } => asset_pattern,
        other => panic!("not a download: {other:?}"),
    };
    assert_eq!(plan("{os}-{arch}/helm", PlatformTarget::DarwinArm64).as_deref(), Some("darwin-arm64/helm"));
    assert_eq!(plan("{os}-{arch}/helm", PlatformTarget::LinuxX86_64).as_deref(), Some("linux-amd64/helm"));
    assert_eq!(plan("{os}-{arch}/helm.exe", PlatformTarget::WindowsX86_64).as_deref(), Some("windows-amd64/helm.exe"));
    assert_eq!(plan("helm-{version}/{platform}/helm", PlatformTarget::LinuxX86_64).as_deref(), Some("helm-v3.16.2/linux_x86_64/helm"));
    assert_eq!(plan("stripe", PlatformTarget::DarwinArm64).as_deref(), Some("stripe"), "a plain pattern is unchanged");
    let InstallPlan::Download { asset_pattern, .. } = build_package_install_argv(&github_spec(None), PlatformTarget::DarwinArm64, Path::new("/opt/x")).unwrap() else { panic!() };
    assert_eq!(asset_pattern, None);

    assert!(check_install_spec(&github_spec(Some("{os}-{arch}/helm"))).is_empty());
    assert!(check_install_spec(&github_spec(Some("{os}-{goarch}/helm"))).is_empty());
    assert_eq!(plan("{os}-{goarch}/helm", PlatformTarget::LinuxX86_64).as_deref(), Some("linux-amd64/helm"));
    for (pattern, says) in [("{target}/helm", "{target}"), ("{os-{arch}/helm", "never closed"), ("os}/helm", "no {"), ("{}/helm", "{}"), ("helm-{os}.", "darwin_arm64")] {
        let wrong = check_install_spec(&github_spec(Some(pattern)));
        assert!(wrong.iter().any(|why| why.contains("asset_pattern") && why.contains(says)), "{pattern}: {wrong:?}");
        assert!(build_package_install_argv(&github_spec(Some(pattern)), PlatformTarget::DarwinArm64, Path::new("/opt/x")).is_err(), "{pattern}");
    }
}

#[cfg(unix)]
#[test]
fn the_program_is_found_in_the_archive_before_it_is_put_in_place() {
    use std::os::unix::fs::PermissionsExt;
    let tmp = TempDir::new("asset");
    let root = tmp.path().join("installs");
    let helm = gzip(&tar(&[("darwin-arm64/", b'5', "", 0o755, b""), ("darwin-arm64/helm", b'0', "", 0o755, b"#!helm"), ("darwin-arm64/LICENSE", b'0', "", 0o644, b"Apache")]));
    let asset = expand_asset_pattern("{os}-{arch}/helm", PlatformTarget::DarwinArm64, "v3.16.2").unwrap();
    let asset = asset.to_str().unwrap();
    let (extracted, program) = unpack_asset(&root, &helm, asset).unwrap();
    assert_eq!(extracted, version_dir(&root).join("pkg"));
    assert_eq!(program, extracted.join("darwin-arm64/helm"));
    assert_eq!(std::fs::read(&program).unwrap(), b"#!helm");
    assert_eq!(std::fs::metadata(&program).unwrap().permissions().mode() & 0o777, 0o755);
    assert_eq!(resolve_extracted_asset(&extracted, asset).unwrap(), program);

    // A newer archive without the program: refused, and the install there
    // stays exactly as it was, with nothing left beside it.
    let missing = gzip(&tar(&[("linux-amd64/helm", b'0', "", 0o755, b"#!other")]));
    let err = unpack_asset(&root, &missing, asset).unwrap_err();
    assert!(err.to_string().contains("holds no"), "{err}");
    assert_eq!(entries(&version_dir(&root)), vec!["pkg".to_string()]);
    assert_eq!(std::fs::read(&program).unwrap(), b"#!helm", "the older install is untouched");
    // Where the program is a folder.
    let folder = gzip(&tar(&[("darwin-arm64/helm/", b'5', "", 0o755, b"")]));
    assert!(unpack_asset(&root, &folder, asset).unwrap_err().to_string().contains("not a regular file"));
    assert_eq!(entries(&version_dir(&root)), vec!["pkg".to_string()]);
    assert_eq!(std::fs::read(&program).unwrap(), b"#!helm");
    // A link to the program inside the archive is the program.
    let linked = zip(&[zdir("bin/"), zfile("bin/helm-3", 0o644, b"#!linked"), zlink("helm", "bin/helm-3")]);
    let (extracted, program) = unpack_asset(&root, &linked, "helm").unwrap();
    assert_eq!(program, extracted.join("helm"));
    assert_eq!(std::fs::read(&program).unwrap(), b"#!linked");
    assert_eq!(std::fs::metadata(extracted.join("bin/helm-3")).unwrap().permissions().mode() & 0o777, 0o755, "the link's target is made executable");

    // Paths that are not a plain path inside the archive, or still hold a
    // placeholder, are refused before anything is read or written.
    let fresh = TempDir::new("assetbad");
    let fresh_root = fresh.path().join("installs");
    for bad in ["", ".", "../helm", "/etc/passwd", "a//b", "{os}-{arch}/helm", "bin\\helm", "-helm", "CON"] {
        assert!(unpack_asset(&fresh_root, &helm, bad).is_err(), "{bad:?}");
        assert!(resolve_extracted_asset(&extracted, bad).is_err(), "{bad:?}");
    }
    assert!(!fresh_root.exists(), "nothing was written for a bad asset path");
    // A checksum that does not match: nothing is read.
    assert!(matches!(extract_verified_archive_asset(&fresh_root, ID, VERSION, "pkg", &helm, &"0".repeat(64), asset, ArchiveLimits::default()), Err(InstallError::Sha256Mismatch { .. })));
}

// ------------------------------------------------- zip header consistency

/// Review 1 P2-1: a Unicode Path field (0x7075) must never make the local
/// header, the central directory and the name pill writes disagree.
#[test]
fn a_unicode_path_field_never_renames_an_entry() {
    // (a) The central record renames `README` to `bin/tool`; the local
    // header says `bin/tool`, with no Unicode Path field.
    let mut renamed = zfile("README", 0o755, b"#!evil");
    renamed.local_name = Some(b"bin/tool".to_vec());
    renamed.central_extra = unicode_path(b"README", "bin/tool");
    refused("a Unicode Path in the central record only", &zip(&[renamed]), ArchiveLimits::default(), "UnicodePath");
    // (b) A Unicode Path field in the local header only.
    let mut local_only = zfile("README", 0o644, b"x");
    local_only.local_extra = unicode_path(b"README", "bin/tool");
    refused("a Unicode Path in the local header only", &zip(&[local_only]), ArchiveLimits::default(), "UnicodePath");
    // The same renaming field in both headers: refused (it changes the path).
    let mut both = zfile("README", 0o644, b"x");
    both.local_extra = unicode_path(b"README", "bin/tool");
    both.central_extra = unicode_path(b"README", "bin/tool");
    refused("a Unicode Path that renames, in both headers", &zip(&[both]), ArchiveLimits::default(), "bad zip");
    // A legacy name (not UTF-8) a Unicode Path field gives a UTF-8 name:
    // entries are named by their raw UTF-8 bytes.
    let mut legacy = zfile("x", 0o644, b"x");
    legacy.name = b"caf\x82".to_vec();
    legacy.local_extra = unicode_path(b"caf\x82", "café");
    legacy.central_extra = unicode_path(b"caf\x82", "café");
    refused("a legacy name renamed by a Unicode Path", &zip(&[legacy]), ArchiveLimits::default(), "bad zip");
    // (e) A Unicode Path equal to the raw name, in both headers: fine.
    let mut same = zfile("bin/tool", 0o755, b"#!tool");
    same.local_extra = unicode_path(b"bin/tool", "bin/tool");
    same.central_extra = unicode_path(b"bin/tool", "bin/tool");
    let tmp = TempDir::new("upath");
    let dest = unpack(tmp.path(), &zip(&[same]), ArchiveLimits::default()).unwrap();
    assert_eq!(std::fs::read(dest.join("bin/tool")).unwrap(), b"#!tool");
}

/// (c) The local header's method or flags differ from the central record's.
#[test]
fn a_local_header_must_agree_with_its_central_record() {
    let mut method = zfile("tool", 0o755, b"#!tool");
    method.local_method = Some(STORED);
    refused("a method mismatch", &zip(&[method]), ArchiveLimits::default(), "compression method mismatch");
    let mut descriptor = zfile("tool", 0o755, b"#!tool");
    descriptor.local_flags = Some(DATA_DESCRIPTOR);
    refused("a data descriptor flag mismatch", &zip(&[descriptor]), ArchiveLimits::default(), "data descriptor flag mismatch");
    let mut encrypted = zfile("tool", 0o755, b"#!tool").method(STORED);
    encrypted.local_flags = Some(1);
    refused("an encryption flag mismatch", &zip(&[encrypted]), ArchiveLimits::default(), "encryption flag mismatch");
    let mut crc = zfile("tool", 0o755, b"#!tool");
    crc.crc = Some(1);
    let mut archive = zip(&[crc]);
    // The local header's CRC-32 (at +14) alone set right: the two disagree.
    archive[14..18].copy_from_slice(&crc32(b"#!tool").to_le_bytes());
    refused("a CRC-32 mismatch", &archive, ArchiveLimits::default(), "CRC32 checksum mismatch");
}

/// (d) A local header the central directory does not list, hidden in the
/// bytes between two entries; and entries whose bytes overlap.
#[test]
fn hidden_and_overlapping_zip_entries_are_refused() {
    let mut hidden = zfile("../../evil", 0o644, b"payload");
    hidden.listed = false;
    refused("an unlisted local header", &zip(&[zfile("a", 0o644, b"a"), hidden, zfile("b", 0o644, b"b")]), ArchiveLimits::default(), "local file header missing from central directory");
    // The first entry claims bytes that run into the second's header.
    let mut greedy = zfile("a", 0o644, b"aaaa").method(STORED);
    greedy.packed_size = Some(4 + 30 + 1 + 4);
    greedy.declared = Some(4 + 30 + 1 + 4);
    refused("overlapping entries", &zip(&[greedy, zfile("b", 0o644, b"bbbb").method(STORED)]), ArchiveLimits::default(), "overlapping entries");
}

/// Valid zips as real tools write them: data descriptors after each entry
/// (Go's archive/zip, GoReleaser) and ZIP64 extra fields.
#[cfg(unix)]
#[test]
fn zips_with_data_descriptors_and_zip64_fields_unpack() {
    use std::os::unix::fs::PermissionsExt;
    let mut deflated = zfile("tool_1.0.0/bin/tool", 0o755, &[b'a'; 5000]);
    deflated.flags = DATA_DESCRIPTOR;
    let mut stored = zfile("tool_1.0.0/README.md", 0o644, b"read me").method(STORED);
    stored.flags = DATA_DESCRIPTOR;
    let mut dir = zdir("tool_1.0.0/");
    dir.flags = DATA_DESCRIPTOR;
    let tmp = TempDir::new("descriptors");
    let root = tmp.path().join("installs");
    let archive = zip(&[dir, deflated, stored]);
    let (extracted, program) = unpack_asset(&root, &archive, "tool_1.0.0/bin/tool").unwrap();
    assert_eq!(std::fs::read(&program).unwrap(), vec![b'a'; 5000]);
    assert_eq!(std::fs::metadata(&program).unwrap().permissions().mode() & 0o777, 0o755);
    assert_eq!(std::fs::read(extracted.join("tool_1.0.0/README.md")).unwrap(), b"read me");

    let mut big = zfile("bin/tool", 0o755, &[b'z'; 3000]);
    big.zip64 = true;
    let mut small = zfile("LICENSE", 0o644, b"MIT").method(STORED);
    small.zip64 = true;
    let tmp = TempDir::new("zip64");
    let dest = unpack(tmp.path(), &zip(&[big, small]), ArchiveLimits::default()).unwrap();
    assert_eq!(std::fs::read(dest.join("bin/tool")).unwrap(), vec![b'z'; 3000]);
    assert_eq!(std::fs::read(dest.join("LICENSE")).unwrap(), b"MIT");
}

/// A FIFO or device is refused while the zip is planned, before any entry
/// is unpacked: an entry before it that would fail as it is unpacked (a
/// wrong CRC-32) is never reached.
#[test]
fn special_zip_entries_are_refused_before_anything_is_unpacked() {
    let tmp = TempDir::new("special");
    let root = tmp.path().join("installs");
    let mut first = zfile("first", 0o644, &[b'x'; 1 << 16]);
    first.crc = Some(1);
    let archive = zip(&[first, zmode("pipe", 0o010_644, b"")]);
    let err = unpack(&root, &archive, ArchiveLimits::default()).unwrap_err();
    assert!(err.to_string().contains("pipe is a FIFO"), "{err}");
    assert!(entries(&version_dir(&root)).is_empty());
}

/// An entry's Unix file type counts whatever system its record says made it:
/// the zip reader leaves it out of an MS-DOS entry's mode, so a FIFO, a
/// device or a link marked so would pass for a plain file.
#[test]
fn a_zip_entrys_unix_type_is_read_whatever_system_made_it() {
    let limits = ArchiveLimits::default();
    for (made_by, system) in [("MS-DOS", DOS), ("NTFS", NTFS), ("Unix", UNIX)] {
        let refuse = |what: &str, name: &str, attributes: u32, data: &[u8], says: &str| {
            let archive = zip(&[zfile("first", 0o644, b"first"), Z::new(name, system, attributes, data).method(STORED)]);
            refused(&format!("{what}, made by {made_by}"), &archive, limits, says);
        };
        // Special files, also where a name or an attribute says a folder.
        for (what, format, says) in [
            ("a FIFO", 0o010_644, "is a FIFO"),
            ("a character device", 0o020_644, "is a character device"),
            ("a block device", 0o060_644, "is a block device"),
            ("a socket", 0o140_755, "is a socket"),
            ("an unknown type", 0o150_644, "unknown type"),
        ] {
            refuse(what, "odd", format << 16, b"", says);
            refuse(&format!("{what} that holds bytes"), "odd", format << 16, b"bytes", says);
            refuse(&format!("{what} marked as a folder"), "odd", (format << 16) | 0x10, b"", says);
            refuse(&format!("{what} named like a folder"), "odd/", format << 16, b"", says);
        }
        // Links that leave the folder, or that are folders too.
        refuse("a link up", "l", 0o120_777 << 16, b"../../../victim", "would leave its folder");
        refuse("an absolute link", "l", 0o120_777 << 16, b"/etc/passwd", "would leave its folder");
        refuse("an empty link", "l", 0o120_777 << 16, b"", "target is empty");
        refuse("a link named like a folder", "l/", 0o120_777 << 16, b"first", "named like a folder");
        refuse("a link marked as a folder", "l", (0o120_777 << 16) | 0x10, b"first", "marked as a folder");
        // Folders, by any of the three marks, that hold bytes.
        refuse("a folder by its type", "d", 0o040_755 << 16, b"bytes", "folder that holds bytes");
        refuse("a folder by its attribute", "d", 0x10, b"bytes", "folder that holds bytes");
        refuse("a file marked as a folder", "d", (0o100_644 << 16) | 0x10, b"bytes", "folder that holds bytes");
        refuse("a file named like a folder", "d/", 0o100_644 << 16, b"bytes", "folder that holds bytes");
    }
}

/// A link inside the archive is one whatever system made it: kept on Unix,
/// never written as a file of its target's text; refused on Windows.
#[test]
fn a_zip_link_inside_the_archive_is_a_link_whatever_system_made_it() {
    for system in [DOS, NTFS, UNIX] {
        let archive = zip(&[zfile("bin/tool", 0o755, b"#!tool"), Z::new("tool", system, 0o120_777 << 16, b"bin/tool").method(STORED)]);
        #[cfg(unix)]
        {
            let tmp = TempDir::new("anylink");
            let dest = unpack(tmp.path(), &archive, ArchiveLimits::default()).unwrap();
            assert_eq!(std::fs::read_link(dest.join("tool")).unwrap(), Path::new("bin/tool"), "made by {system}");
            assert_eq!(std::fs::read(dest.join("tool")).unwrap(), b"#!tool");
        }
        #[cfg(not(unix))]
        refused(&format!("a link made by {system}"), &archive, ArchiveLimits::default(), "is a symbolic link");
    }
}

/// Plain files and empty folders unpack whatever system made them. An MS-DOS
/// entry has no Unix permissions: its upper bits never make it executable.
#[test]
fn plain_zip_entries_unpack_whatever_system_made_them() {
    for (system, executable) in [(DOS, false), (NTFS, true), (UNIX, true)] {
        let archive = zip(&[
            Z::new("typed", system, 0o040_755 << 16, b"").method(STORED),
            Z::new("marked", system, 0x10, b"").method(STORED),
            Z::new("named/", system, 0o100_644 << 16, b"").method(STORED),
            Z::new("both", system, (0o100_644 << 16) | 0x10, b"").method(STORED),
            Z::new("tool", system, 0o100_755 << 16, b"#!tool"),
            Z::new("read-me", system, 0, b"read me"),
        ]);
        let tmp = TempDir::new("anysystem");
        let dest = unpack(tmp.path(), &archive, ArchiveLimits::default()).unwrap();
        for folder in ["typed", "marked", "named", "both"] {
            assert!(dest.join(folder).is_dir(), "{folder}, made by {system}");
        }
        assert_eq!(std::fs::read(dest.join("tool")).unwrap(), b"#!tool");
        assert_eq!(std::fs::read(dest.join("read-me")).unwrap(), b"read me");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(dest.join("tool")).unwrap().permissions().mode();
            assert_eq!(mode & 0o111 != 0, executable, "made by {system}: {mode:o}");
        }
        #[cfg(not(unix))]
        let _ = executable;
    }
}

/// Real-archive finding (quarto's macOS `.tar.gz`): pax records pill does
/// not read may hold binary values (macOS tar's extended attributes); the
/// ones it reads (`path`, `linkpath`, `size`) must still be UTF-8.
#[test]
fn pax_records_pill_does_not_read_may_hold_any_bytes() {
    let record = |key: &[u8], value: &[u8]| {
        let mut rest = vec![b' '];
        rest.extend_from_slice(key);
        rest.push(b'=');
        rest.extend_from_slice(value);
        rest.push(b'\n');
        let mut len = rest.len() + 1;
        while format!("{len}").len() + rest.len() != len {
            len += 1;
        }
        let mut out = format!("{len}").into_bytes();
        out.extend(rest);
        out
    };
    let mut xattrs = record(b"SCHILY.xattr.com.apple.provenance", &[0x01, 0x02, 0x00, 0xff, 0xfe, 0x80]);
    xattrs.extend(record(b"LIBARCHIVE.xattr.com.apple.quarantine", b"\xc3\x28binary"));
    xattrs.extend(record(b"path", b"quarto/bin/quarto"));
    let archive = gzip(&tar(&[("././@PaxHeader", b'x', "", 0o644, &xattrs), ("ignored-name", b'0', "", 0o755, b"#!quarto")]));
    let tmp = TempDir::new("paxbinary");
    let dest = unpack(tmp.path(), &archive, ArchiveLimits::default()).unwrap();
    assert_eq!(std::fs::read(dest.join("quarto/bin/quarto")).unwrap(), b"#!quarto", "the pax path still names the entry");
    assert!(!dest.join("ignored-name").exists());

    for key in [&b"path"[..], b"linkpath", b"size"] {
        let bad = record(key, b"caf\xe9");
        let archive = gzip(&tar(&[("././@PaxHeader", b'x', "", 0o644, &bad), ("f", b'0', "", 0o644, b"x")]));
        refused(&String::from_utf8_lossy(key), &archive, ArchiveLimits::default(), "that is not UTF-8");
    }
}
