//! Reads a macOS flat installer package (`.pkg`) without installing it.
//!
//! A flat package is a XAR archive: a 28-byte header, a zlib-compressed XML
//! table of contents, then a heap holding the files the table names. A
//! component package carries what it installs as one file, `Payload`: a
//! gzip-compressed cpio archive in the portable `odc` format (`070707`).
//! [`read_payload`] finds the package's one `Payload`, checks every offset
//! and size against the bytes it was given, and hands the payload's entries
//! to the caller one at a time, as they stream out of the gzip: never held
//! whole, never written here. The caller's extractor decides where each
//! entry goes and refuses what its rules refuse (links, devices, names that
//! climb out, sizes over its limits).
//!
//! Nothing here runs anything. The package's `Scripts` (its preinstall and
//! postinstall programs), its `Distribution` (installer JavaScript), `Bom`
//! and `PackageInfo` are never read. No signature is checked either: the
//! caller pins the whole file's SHA-256 before calling, which covers every
//! byte read here.
//!
//! Refused, by design and so never guessed at: a package with no `Payload`
//! or more than one (a product archive of several components), a `Payload`
//! the table stores compressed a second time, a payload that is not a gzip
//! (or bare) `odc` cpio (`pbzx`, `newc`, bzip2), a hard-linked file, a
//! name or link target over [`NAME_MOST`] bytes, and anything after the
//! cpio's trailer but zero padding.

#![forbid(unsafe_code)]

use std::fmt;
use std::io::{self, BufReader, Read};

/// A XAR archive's first four bytes.
pub const MAGIC: [u8; 4] = *b"xar!";

/// The largest table of contents read, inflated: a component package's is
/// a few KiB (the AWS CLI's, 16 KiB).
pub const TOC_MOST: u64 = 1024 * 1024;

/// The most XML nodes the table of contents may hold.
const TOC_NODES_MOST: u32 = 100_000;

/// How deep the table's folders may nest.
const TOC_DEPTH_MOST: usize = 16;

/// The longest entry name or link target read, in bytes.
pub const NAME_MOST: u64 = 4096;

/// The most zero padding read after the cpio's trailer.
const PADDING_MOST: u64 = 1024 * 1024;

/// What one payload entry is.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum EntryKind {
    /// A regular file, and whether any of its execute bits is set.
    File { executable: bool },
    Dir,
    /// A symbolic link to this target, as the archive writes it: unchecked
    /// here, for the extractor to keep inside its folder or refuse.
    Symlink(String),
    /// A FIFO, a device, a socket or anything else: for the extractor to
    /// refuse.
    Special(&'static str),
}

/// Why a package was not read.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Error(String);

impl Error {
    fn new(why: impl Into<String>) -> Self {
        Self(why.into())
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "invalid macOS installer package: {}", self.0)
    }
}

impl std::error::Error for Error {}

impl From<Error> for String {
    fn from(err: Error) -> Self {
        err.to_string()
    }
}

/// Whether `bytes` start as a XAR archive (a flat `.pkg` is one).
pub fn is_pkg(bytes: &[u8]) -> bool {
    bytes.starts_with(&MAGIC)
}

fn cut_short(what: &str) -> Error {
    Error::new(format!("{what} is cut short"))
}

fn io_error(what: &str, err: io::Error) -> Error {
    match err.kind() {
        io::ErrorKind::UnexpectedEof => cut_short(what),
        _ => Error::new(format!("{what}: {err}")),
    }
}

/// The package's one `Payload`, as the heap stores it.
fn payload_bytes(pkg: &[u8]) -> Result<&[u8], Error> {
    let header = pkg.get(..28).ok_or_else(|| cut_short("the XAR header"))?;
    if header[..4] != MAGIC {
        return Err(Error::new("it is not a XAR archive"));
    }
    let header_size = u64::from(u16::from_be_bytes([header[4], header[5]]));
    let version = u16::from_be_bytes([header[6], header[7]]);
    let toc_packed = u64::from_be_bytes(header[8..16].try_into().expect("8 bytes"));
    let toc_size = u64::from_be_bytes(header[16..24].try_into().expect("8 bytes"));
    if version != 1 {
        return Err(Error::new(format!("XAR version {version}: only version 1 is read")));
    }
    if header_size < 28 {
        return Err(Error::new("the XAR header is shorter than 28 bytes"));
    }
    if toc_size == 0 || toc_size > TOC_MOST {
        return Err(Error::new(format!("its table of contents is {toc_size} bytes: at most {TOC_MOST} are read")));
    }
    let len = pkg.len() as u64;
    let heap = header_size.checked_add(toc_packed).filter(|end| *end <= len).ok_or_else(|| cut_short("its table of contents"))?;
    let packed = &pkg[header_size as usize..heap as usize];
    let mut toc = Vec::with_capacity(toc_size as usize);
    flate2::read::ZlibDecoder::new(packed).take(toc_size + 1).read_to_end(&mut toc).map_err(|err| io_error("its table of contents", err))?;
    if toc.len() as u64 != toc_size {
        return Err(Error::new("its table of contents is not the size its header says"));
    }
    let text = std::str::from_utf8(&toc).map_err(|_| Error::new("its table of contents is not UTF-8"))?;
    let options = roxmltree::ParsingOptions { allow_dtd: false, nodes_limit: TOC_NODES_MOST, ..Default::default() };
    let doc = roxmltree::Document::parse_with_options(text, options).map_err(|err| Error::new(format!("its table of contents is not XML it reads: {err}")))?;
    let root = doc.root_element();
    if root.tag_name().name() != "xar" {
        return Err(Error::new("its table of contents is not a XAR one"));
    }
    let toc = one_child(root, "toc")?.ok_or_else(|| Error::new("its table of contents has no <toc>"))?;
    let mut payloads = Vec::new();
    find_payloads(toc, 0, &mut payloads)?;
    let data = match payloads.as_slice() {
        [] => return Err(Error::new("it holds no Payload")),
        [data] => *data,
        more => return Err(Error::new(format!("it holds {} Payloads: only a package of one component is read", more.len()))),
    };
    let number = |name: &str| -> Result<u64, Error> {
        let text = one_child(data, name)?.and_then(|node| node.text()).map(str::trim).ok_or_else(|| Error::new(format!("its Payload has no {name}")))?;
        if text.is_empty() || text.len() > 19 || !text.bytes().all(|b| b.is_ascii_digit()) {
            return Err(Error::new(format!("its Payload's {name} is not a number")));
        }
        text.parse().map_err(|_| Error::new(format!("its Payload's {name} is not a number")))
    };
    let (offset, length, size) = (number("offset")?, number("length")?, number("size")?);
    let encoding = one_child(data, "encoding")?.and_then(|node| node.attribute("style")).unwrap_or("application/octet-stream");
    if encoding != "application/octet-stream" || length != size {
        return Err(Error::new(format!("its Payload is stored as {encoding}: only a Payload stored as it is is read")));
    }
    let start = heap.checked_add(offset).ok_or_else(|| cut_short("its Payload"))?;
    let end = start.checked_add(length).filter(|end| *end <= len).ok_or_else(|| cut_short("its Payload"))?;
    Ok(&pkg[start as usize..end as usize])
}

/// The one element child of `node` named `name`, if any: two are refused.
fn one_child<'a, 'i>(node: roxmltree::Node<'a, 'i>, name: &str) -> Result<Option<roxmltree::Node<'a, 'i>>, Error> {
    let mut found = node.children().filter(|child| child.is_element() && child.tag_name().name() == name);
    let first = found.next();
    if found.next().is_some() {
        return Err(Error::new(format!("its table of contents has two <{name}> in one place")));
    }
    Ok(first)
}

/// The `<data>` of every file named `Payload` under `node`, a folder of
/// the table, in order. A file's every `<name>` must say the same.
fn find_payloads<'a, 'i>(node: roxmltree::Node<'a, 'i>, depth: usize, out: &mut Vec<roxmltree::Node<'a, 'i>>) -> Result<(), Error> {
    if depth > TOC_DEPTH_MOST {
        return Err(Error::new("its table of contents nests too deep"));
    }
    for file in node.children().filter(|child| child.is_element() && child.tag_name().name() == "file") {
        let mut names = file.children().filter(|child| child.is_element() && child.tag_name().name() == "name").map(|name| name.text().unwrap_or(""));
        let name = names.next().unwrap_or("");
        if names.any(|other| other != name) {
            return Err(Error::new("a file of its table of contents has two different names"));
        }
        let kind = one_child(file, "type")?.and_then(|node| node.text()).unwrap_or("");
        if kind == "file" && name == "Payload" {
            out.push(one_child(file, "data")?.ok_or_else(|| Error::new("its Payload has no <data>"))?);
        }
        find_payloads(file, depth + 1, out)?;
    }
    Ok(())
}

/// One `odc` header's octal field.
fn octal(field: &[u8], what: &str) -> Result<u64, Error> {
    if field.is_empty() || !field.iter().all(|b| (b'0'..=b'7').contains(b)) {
        return Err(Error::new(format!("a cpio header's {what} is not octal")));
    }
    Ok(field.iter().fold(0u64, |value, b| (value << 3) | u64::from(b - b'0')))
}

/// Reads exactly `size` bytes (at most [`NAME_MOST`]) of `reader`.
fn small(reader: &mut impl Read, size: u64, what: &str) -> Result<Vec<u8>, Error> {
    if size > NAME_MOST {
        return Err(Error::new(format!("{what} is longer than {NAME_MOST} bytes")));
    }
    let mut buf = vec![0u8; size as usize];
    reader.read_exact(&mut buf).map_err(|err| io_error(what, err))?;
    Ok(buf)
}

/// The kind of a file by the type bits of its mode.
fn special(mode: u64) -> &'static str {
    match mode & 0o170_000 {
        0o010_000 => "FIFO",
        0o020_000 => "character device",
        0o060_000 => "block device",
        0o140_000 => "socket",
        _ => "file of an unknown kind",
    }
}

/// Reads the package's one component's payload and hands each entry to
/// `each`: its name as the archive writes it (`./aws-cli/aws`, `.` for the
/// root), its kind, and a reader of exactly its bytes (empty but for a
/// regular file). `each` must refuse what its extractor refuses; an error
/// it returns stops the reading and is returned as it is.
///
/// Pin and check the whole package's SHA-256 before calling: nothing here
/// verifies the package's own checksums or signature.
pub fn read_payload<E: From<Error>>(pkg: &[u8], mut each: impl FnMut(&str, EntryKind, &mut dyn Read) -> Result<(), E>) -> Result<(), E> {
    let payload = payload_bytes(pkg)?;
    let stream: Box<dyn Read + '_> = if payload.starts_with(&[0x1f, 0x8b]) {
        // Every member, as `gzip -d` reads it: what follows the first is
        // read as more of the cpio, never skipped.
        Box::new(flate2::read::MultiGzDecoder::new(payload))
    } else if payload.starts_with(b"070707") {
        Box::new(payload)
    } else if payload.starts_with(b"pbzx") {
        return Err(Error::new("its Payload is a pbzx (xz) stream: only a gzip cpio Payload is read").into());
    } else {
        return Err(Error::new("its Payload is not a gzip cpio archive").into());
    };
    let mut cpio = BufReader::with_capacity(64 * 1024, stream);
    loop {
        let mut header = [0u8; 76];
        cpio.read_exact(&mut header).map_err(|err| io_error("the payload's cpio", err))?;
        if &header[..6] != b"070707" {
            let what = if header.starts_with(b"07070") { "a cpio format other than odc (070707)" } else { "not a cpio header" };
            return Err(Error::new(format!("the payload holds {what}")).into());
        }
        let mode = octal(&header[18..24], "mode")?;
        let nlink = octal(&header[36..42], "link count")?;
        let name_size = octal(&header[59..65], "name size")?;
        let size = octal(&header[65..76], "file size")?;
        if name_size < 2 {
            return Err(Error::new("a cpio entry has no name").into());
        }
        let mut name = small(&mut cpio, name_size, "a cpio entry's name")?;
        if name.pop() != Some(0) || name.contains(&0) {
            return Err(Error::new("a cpio entry's name is not one NUL-ended name").into());
        }
        let name = String::from_utf8(name).map_err(|_| Error::new("a cpio entry's name is not UTF-8"))?;
        if name == "TRAILER!!!" {
            // Only zero padding may follow, and the gzip must end well.
            let mut rest = Vec::new();
            (&mut cpio).take(PADDING_MOST + 1).read_to_end(&mut rest).map_err(|err| io_error("the payload", err))?;
            if rest.len() as u64 > PADDING_MOST || rest.iter().any(|b| *b != 0) {
                return Err(Error::new("the payload holds data after its cpio's end").into());
            }
            return Ok(());
        }
        match mode & 0o170_000 {
            0o100_000 => {
                if nlink > 1 {
                    return Err(Error::new(format!("{name} is a hard-linked file: not read")).into());
                }
                let mut body = (&mut cpio).take(size);
                each(&name, EntryKind::File { executable: mode & 0o111 != 0 }, &mut body)?;
                // What `each` left unread, read past; if the stream ended
                // first, the file was cut short.
                io::copy(&mut body, &mut io::sink()).map_err(|err| io_error("the payload", err))?;
                if body.limit() != 0 {
                    return Err(cut_short(&name).into());
                }
            }
            0o040_000 => {
                if size != 0 {
                    return Err(Error::new(format!("the folder {name} has a body")).into());
                }
                each(&name, EntryKind::Dir, &mut io::empty())?;
            }
            0o120_000 => {
                let target = small(&mut cpio, size, "a link's target")?;
                if target.is_empty() || target.contains(&0) {
                    return Err(Error::new(format!("{name} links to no target")).into());
                }
                let target = String::from_utf8(target).map_err(|_| Error::new(format!("{name} links to a target that is not UTF-8")))?;
                each(&name, EntryKind::Symlink(target), &mut io::empty())?;
            }
            _ => {
                each(&name, EntryKind::Special(special(mode)), &mut io::empty())?;
                // An extractor that lets one by reads none of its body.
                let mut body = (&mut cpio).take(size);
                io::copy(&mut body, &mut io::sink()).map_err(|err| io_error("the payload", err))?;
                if body.limit() != 0 {
                    return Err(cut_short(&name).into());
                }
            }
        }
    }
}

#[cfg(any(test, feature = "test-fixtures"))]
pub mod fixtures;

#[cfg(test)]
mod tests;
