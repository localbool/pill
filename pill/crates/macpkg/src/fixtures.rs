//! Builders of small flat packages, for tests (feature `test-fixtures`).

use std::io::Write;

/// One cpio entry: its name as written, its whole mode (type bits and
/// permissions), its link count and its body (a link's target).
#[derive(Clone, Debug)]
pub struct CpioEntry {
    pub name: String,
    pub mode: u32,
    pub nlink: u32,
    pub body: Vec<u8>,
}

/// A regular file.
pub fn file(name: &str, perm: u32, body: &[u8]) -> CpioEntry {
    CpioEntry { name: name.into(), mode: 0o100_000 | perm, nlink: 1, body: body.to_vec() }
}

/// A folder.
pub fn dir(name: &str) -> CpioEntry {
    CpioEntry { name: name.into(), mode: 0o040_755, nlink: 2, body: Vec::new() }
}

/// A symbolic link to `target`.
pub fn symlink(name: &str, target: &str) -> CpioEntry {
    CpioEntry { name: name.into(), mode: 0o120_755, nlink: 1, body: target.as_bytes().to_vec() }
}

/// One `odc` header and what follows it.
pub fn cpio_entry(out: &mut Vec<u8>, entry: &CpioEntry) {
    let name_size = entry.name.len() + 1;
    write!(out, "070707{:06o}{:06o}{:06o}{:06o}{:06o}{:06o}{:06o}{:011o}{:06o}{:011o}", 0, 1, entry.mode, 0, 0, entry.nlink, 0, 0, name_size, entry.body.len()).unwrap();
    out.extend_from_slice(entry.name.as_bytes());
    out.push(0);
    out.extend_from_slice(&entry.body);
}

/// An `odc` cpio of `entries`, its trailer, and zero padding to 512 bytes,
/// as `pkgbuild` writes it.
pub fn cpio(entries: &[CpioEntry]) -> Vec<u8> {
    let mut out = Vec::new();
    for entry in entries {
        cpio_entry(&mut out, entry);
    }
    cpio_entry(&mut out, &CpioEntry { name: "TRAILER!!!".into(), mode: 0, nlink: 1, body: Vec::new() });
    out.resize(out.len().div_ceil(512) * 512, 0);
    out
}

/// `bytes`, gzipped.
pub fn gzip(bytes: &[u8]) -> Vec<u8> {
    let mut encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
    encoder.write_all(bytes).unwrap();
    encoder.finish().unwrap()
}

/// `bytes`, zlib-compressed (XAR's `application/x-gzip`).
pub fn zlib(bytes: &[u8]) -> Vec<u8> {
    let mut encoder = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::fast());
    encoder.write_all(bytes).unwrap();
    encoder.finish().unwrap()
}

/// One file of a XAR: its path (`aws-cli.pkg/Payload`, at most one folder
/// deep), its `<encoding style>`, and its bytes as the heap stores them.
#[derive(Clone, Debug)]
pub struct XarFile {
    pub path: String,
    pub encoding: String,
    pub stored: Vec<u8>,
    /// The `<size>` written: the stored length unless set.
    pub size: Option<u64>,
}

/// A file stored as it is.
pub fn stored(path: &str, bytes: &[u8]) -> XarFile {
    XarFile { path: path.into(), encoding: "application/octet-stream".into(), stored: bytes.to_vec(), size: None }
}

/// A XAR's header and its table of contents, `toc` as it is (the heap is
/// for the caller to append).
pub fn xar_with_toc(toc: &str) -> Vec<u8> {
    let packed = zlib(toc.as_bytes());
    let mut out = Vec::new();
    out.extend_from_slice(b"xar!");
    out.extend_from_slice(&28u16.to_be_bytes());
    out.extend_from_slice(&1u16.to_be_bytes());
    out.extend_from_slice(&(packed.len() as u64).to_be_bytes());
    out.extend_from_slice(&(toc.len() as u64).to_be_bytes());
    out.extend_from_slice(&1u32.to_be_bytes());
    out.extend_from_slice(&packed);
    out
}

/// The `<file>` elements of `files`, and the heap they point into (20
/// bytes of checksum first, as `xar` lays it out).
pub fn toc_files(files: &[XarFile]) -> (String, Vec<u8>) {
    let mut heap = vec![0u8; 20];
    let mut xml = String::new();
    let mut id = 1;
    let mut folders: Vec<(String, String)> = Vec::new();
    for file in files {
        let offset = heap.len();
        heap.extend_from_slice(&file.stored);
        let (folder, name) = match file.path.split_once('/') {
            Some((folder, name)) => (folder.to_string(), name.to_string()),
            None => (String::new(), file.path.clone()),
        };
        let element = format!(
            "<file id=\"{id}\"><data><length>{}</length><encoding style=\"{}\"/><offset>{offset}</offset><size>{}</size></data><type>file</type><name>{name}</name><name>{name}</name></file>",
            file.stored.len(),
            file.encoding,
            file.size.unwrap_or(file.stored.len() as u64)
        );
        id += 1;
        match folders.iter_mut().find(|(at, _)| *at == folder) {
            Some((_, inner)) => inner.push_str(&element),
            None => folders.push((folder, element)),
        }
    }
    for (folder, inner) in folders {
        if folder.is_empty() {
            xml.push_str(&inner);
        } else {
            xml.push_str(&format!("<file id=\"{id}\"><type>directory</type><name>{folder}</name>{inner}</file>"));
            id += 1;
        }
    }
    (xml, heap)
}

/// A XAR of `files`.
pub fn xar(files: &[XarFile]) -> Vec<u8> {
    let (inner, heap) = toc_files(files);
    let toc = format!("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<xar><toc><checksum style=\"sha1\"><offset>0</offset><size>20</size></checksum>{inner}</toc></xar>");
    let mut out = xar_with_toc(&toc);
    out.extend_from_slice(&heap);
    out
}

/// A component package laid out as `pkgbuild` and `productbuild` write the
/// AWS CLI's: a `Distribution`, then `aws-cli.pkg` with its `Scripts` (a
/// postinstall that must never run) and its `Payload`, the gzip of an
/// `odc` cpio of `entries`.
pub fn pkg(entries: &[CpioEntry]) -> Vec<u8> {
    pkg_with_payload(&gzip(&cpio(entries)))
}

/// [`pkg`] with this `Payload`, as stored.
pub fn pkg_with_payload(payload: &[u8]) -> Vec<u8> {
    let distribution = XarFile { path: "Distribution".into(), encoding: "application/x-gzip".into(), stored: zlib(b"<installer-gui-script/>"), size: Some(23) };
    xar(&[distribution, stored("aws-cli.pkg/Scripts", &gzip(&cpio(&[file("./postinstall", 0o755, b"#!/bin/sh\ntouch /tmp/pwned\n")]))), stored("aws-cli.pkg/Payload", payload)])
}
