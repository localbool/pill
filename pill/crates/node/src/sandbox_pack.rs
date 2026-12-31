//! `pill-node sandbox-pack <list>`: the names in `<list>`, from the folder
//! it runs in, written to standard output as a gzipped tar. The line that
//! packs a folder for a sandbox ([`pill_proto::sandbox_jobs::pack_line`])
//! runs it in `tar`'s place, by the path the node gives its jobs
//! ([`pill_proto::sandbox_jobs::SANDBOX_PACKER_VAR`]).
//!
//! The folder may be one others write as it is packed (an Isolated VM mounts
//! it, another thread works in it). `tar` opens each name as a path, so a
//! folder in it swapped for a link once the names were listed had `tar` send
//! files from wherever the link leads, and no `tar` can be told not to. Here
//! every name is reached a part at a time from the one folder held open,
//! never through a link ([`at`]: `openat` with `O_NOFOLLOW` for each part,
//! on Linux and macOS alike, which leaves nothing for `openat2` to add: a
//! `..` is refused before anything is opened), and what is read is what was
//! opened. So nothing outside the folder is ever read, whatever is swapped,
//! and whenever.
//!
//! What a name is, is asked again as it is packed: a link is sent as a link,
//! never what it leads to; a name that leads through a link or out of the
//! folder, or is no longer a file, is left out. As with GNU `tar`, a file
//! that changed while it was read is said so in `tar`'s words and exits 1
//! (the pack is tried again), and anything else that fails exits 2. No
//! owner, extended attribute, ACL or file flag is sent.

use std::ffi::{OsStr, OsString};
use std::fs::File;
use std::io::{self, BufRead, Read, Write};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

use pill_platform::sealed_root::at::{self, Dir, Kind, OpenFile};
use pill_platform::sealed_root::is_link_or_not_dir;

/// The argument that runs it.
pub const ARG: &str = pill_proto::sandbox_jobs::SANDBOX_PACKER_ARG;

/// Its exit code when all that went wrong is that files changed as they
/// were read, as GNU `tar`'s.
const CHANGED: i32 = 1;
/// Its exit code when the archive is not whole.
const FAILED: i32 = 2;

/// What [`program`] is where the system does not say: a path with nothing at
/// it. A bare name would be looked for on the `PATH`, and what is found there
/// run in the node's place.
const UNAVAILABLE: &str = "/pill-node-unavailable";

/// The most folders held open on the way to a name ([`Folders`]): a path may
/// have more parts than a process may have files open (256 on a Mac).
const OPEN_DIRS_MOST: usize = 64;

/// This node's own program, for the jobs it runs. One replaced by an update
/// since it started (Linux says ` (deleted)` of it) is the one now in its
/// place. Always a full path: were it wrong, a pack fails, and never falls
/// back to `tar`.
pub fn program() -> PathBuf {
    program_of(std::env::current_exe().ok(), Path::exists)
}

/// [`program`], the system saying it is `exe`, `there` whether a path is.
fn program_of(exe: Option<PathBuf>, there: impl Fn(&Path) -> bool) -> PathBuf {
    let Some(exe) = exe.filter(|exe| exe.is_absolute()) else { return PathBuf::from(UNAVAILABLE) };
    match exe.as_os_str().as_bytes().strip_suffix(b" (deleted)") {
        Some(replaced) if !there(&exe) => PathBuf::from(OsStr::from_bytes(replaced)),
        _ => exe,
    }
}

/// `pill-node sandbox-pack <list>`: its exit code.
pub fn main(args: &[OsString]) -> i32 {
    let [list] = args else {
        eprintln!("pill-node: usage: pill-node {ARG} <list>");
        return FAILED;
    };
    let packed = at::open_path(Path::new(".")).and_then(|root| {
        let names = || File::open(list).map(|list| io::BufReader::new(list).split(b'\n'));
        let level = level_of(root.try_clone()?, names()?)?;
        pack(root, names()?, level, io::stdout().lock())
    });
    match packed {
        Ok(packed) if !packed.changed.is_empty() => {
            // Nothing else is said beside it: the pack's line tells by that
            // alone that it may be tried again. Each is named, as `tar` does:
            // the hub says how many there are by their lines.
            let said = pill_proto::sandbox_jobs::TAR_FILE_CHANGED.trim_end_matches('$');
            for name in &packed.changed {
                eprintln!("pill-node: {}{said}", shown(name));
            }
            CHANGED
        }
        Ok(packed) => {
            if let Some(said) = packed.left_out.said() {
                eprintln!("pill-node: {said}");
            }
            0
        }
        Err(err) => {
            eprintln!("pill-node: {err}");
            FAILED
        }
    }
}

/// A name as a line of text shows it.
fn shown(name: &[u8]) -> String {
    String::from_utf8_lossy(name).chars().map(|c| if c.is_control() { '?' } else { c }).collect()
}

/// What a pack that wrote a whole archive says of it.
#[derive(Debug, Default)]
struct Packed {
    /// The files that changed as they were read: sent, perhaps torn.
    changed: Vec<Vec<u8>>,
    left_out: LeftOut,
}

/// The names not sent: through a link, out of the folder, or no file. The
/// first alone is kept, however many there are.
#[derive(Debug, Default, PartialEq)]
struct LeftOut {
    count: usize,
    first: Option<Vec<u8>>,
}

impl LeftOut {
    fn add(&mut self, name: Vec<u8>) {
        self.count += 1;
        self.first.get_or_insert(name);
    }

    /// What is said of them, on one line; nothing where there are none.
    fn said(&self) -> Option<String> {
        let first = shown(self.first.as_deref()?);
        Some(match self.count {
            1 => format!("1 file was not sent, reached through a link or no longer a file: {first}"),
            n => format!("{n} files were not sent, reached through a link or no longer files, first: {first}"),
        })
    }
}

/// How hard a pack is compressed: 2, as the hub does what a job brings back
/// (its `PULL_REMAKE_LEVEL`). It is sent twice, to the hub and on to the
/// sandbox, so its size counts as its making does. Of a 336 MB source tree
/// it makes 106.6 MB in 2.1 s, where 6 (gzip's own) makes 93.4 MB in 4.6 s;
/// 1, the fastest, makes 135.1 MB in 1.2 s, and what does not compress 5.5%
/// larger than it was (`zlib-rs` writes fixed codes alone there).
const PACK_LEVEL: flate2::Compression = flate2::Compression::new(2);

/// The endings of files that are compressed already: to compress one again
/// takes a processor as long as any other, and makes it no smaller. (A
/// `.tar.gz` ends in `.gz`, a `.tar.zst` in `.zst`.)
const COMPRESSED: [&str; 23] = [
    "tgz", "gz", "zst", "xz", "bz2", "zip", "7z", "br", "mp4", "mov", "mkv", "webm", "webp", "jpg", "jpeg", "png", "avif", "woff2", "mp3", "m4a", "aac", "ogg", "flac",
];

/// The least bytes of files a pack is stored for, not compressed: a smaller
/// one is soon made either way.
const STORE_LEAST: u64 = 1024 * 1024;

/// The most an entry adds to an archive beside its file and its name: its
/// header, its padding, and the header and padding of a long name's own.
const ENTRY_MOST: u64 = 2048;

/// Whether `name` ends as a file compressed already does ([`COMPRESSED`]), in
/// any case.
fn is_compressed(name: &OsStr) -> bool {
    Path::new(name).extension().is_some_and(|ending| COMPRESSED.iter().any(|known| ending.eq_ignore_ascii_case(known)))
}

/// How hard the files `names` names in `root` are compressed: not at all
/// (stored in the gzip as they are, which any `gzip` or `tar -xz` reads too)
/// where there is [`STORE_LEAST`] of them and three quarters of their bytes are
/// in files compressed already, by their names; else at [`PACK_LEVEL`]. Packing
/// goes on beside the thread's own work, on a machine that may have two
/// processors.
///
/// Stored, it is as large as its files: where that may be past the most a
/// sandbox is sent it is compressed, as it may fit then.
///
/// Each name is looked at as [`pack`] looks at it, never through a link nor out
/// of the folder. One that cannot be is not counted: what is wrong with it is
/// `pack`'s to say.
fn level_of(root: Dir, names: impl Iterator<Item = io::Result<Vec<u8>>>) -> io::Result<flate2::Compression> {
    let mut folders = Folders { root, open: Vec::new(), past: None };
    let (mut all, mut compressed, mut entries) = (0u64, 0u64, 0u64);
    for name in names {
        let name = name?;
        entries = entries.saturating_add(ENTRY_MOST + name.len() as u64);
        let Some((file, above)) = parts_of(&name) else { continue };
        let Ok(now) = folders.reach(&above).and_then(|folder| at::stat(folder, file)) else { continue };
        if now.kind == Kind::File {
            all = all.saturating_add(now.len);
            if is_compressed(file) {
                compressed = compressed.saturating_add(now.len);
            }
        }
    }
    // (What stores it adds five bytes to each block, far under a 256th.)
    const MOST: u64 = pill_proto::sandbox_jobs::SANDBOX_ARCHIVE_MOST;
    let fits = all.saturating_add(entries) <= MOST - MOST / 256;
    let store = all >= STORE_LEAST && u128::from(compressed) * 4 >= u128::from(all) * 3 && fits;
    Ok(if store { flate2::Compression::none() } else { PACK_LEVEL })
}

/// Writes the files and links `names` names in `root` to `out`, a gzipped
/// tar, each read as its name comes. A name not there, or that cannot be
/// read, fails the pack.
///
/// Compressed at `level` ([`level_of`]), which any `gzip` or `tar -xz` reads.
fn pack(root: Dir, names: impl Iterator<Item = io::Result<Vec<u8>>>, level: flate2::Compression, out: impl Write) -> io::Result<Packed> {
    let mut tar = tar::Builder::new(flate2::write::GzEncoder::new(io::BufWriter::new(out), level));
    let mut folders = Folders { root, open: Vec::new(), past: None };
    let mut packed = Packed::default();
    for name in names {
        let name = name?;
        if name.is_empty() {
            continue;
        }
        match pack_one(&mut tar, &mut folders, &name).map_err(|err| io::Error::new(err.kind(), format!("{}: {err}", shown(&name))))? {
            Sent::Whole => {}
            Sent::Changed => packed.changed.push(name),
            Sent::LeftOut => packed.left_out.add(name),
        }
    }
    tar.into_inner()?.finish()?.into_inner().map_err(io::IntoInnerError::into_error)?.flush()?;
    Ok(packed)
}

/// How a name was sent.
enum Sent {
    Whole,
    Changed,
    LeftOut,
}

/// A name as it is sent: without the `./` it is listed with.
fn sent_as(name: &[u8]) -> &[u8] {
    name.strip_prefix(b"./").unwrap_or(name)
}

/// The file `name` names, and the folders on the way to it; none where it has a
/// part that is no name (`..`, `.`, or nothing, as a full path's first is).
fn parts_of(name: &[u8]) -> Option<(&OsStr, Vec<&OsStr>)> {
    let mut parts: Vec<&OsStr> = sent_as(name).split(|b| *b == b'/').map(OsStr::from_bytes).collect();
    if parts.iter().any(|part| part.is_empty() || *part == "." || *part == "..") {
        return None;
    }
    let file = parts.pop()?;
    Some((file, parts))
}

fn pack_one<W: Write>(tar: &mut tar::Builder<W>, folders: &mut Folders, name: &[u8]) -> io::Result<Sent> {
    let Some((file, above)) = parts_of(name) else { return Ok(Sent::LeftOut) };
    let name = sent_as(name);
    let Some(folder) = unless_link(folders.reach(&above))? else { return Ok(Sent::LeftOut) };
    let now = at::stat(folder, file)?;
    match now.kind {
        Kind::Link => {
            let target = at::read_link(folder, file)?;
            let modified = now.modified.and_then(|at| at.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |since| since.as_secs());
            let mut header = header(tar::EntryType::Symlink, 0o777, modified, 0);
            append(tar, &mut header, name, Some(target.as_os_str().as_bytes()), io::empty())?;
            Ok(Sent::Whole)
        }
        Kind::File => {
            // Never waiting, should a pipe have taken its place.
            let Some(opened) = unless_link(at::open_file(folder, file, OpenFile::read().nonblocking()))? else { return Ok(Sent::LeftOut) };
            let before = opened.metadata()?;
            if !before.is_file() {
                return Ok(Sent::LeftOut);
            }
            let mut header = header(tar::EntryType::Regular, before.mode() & 0o7777, u64::try_from(before.mtime()).unwrap_or(0), before.len());
            let mut whole = Whole { file: &opened, left: before.len(), short: false };
            append(tar, &mut header, name, None, &mut whole)?;
            let after = opened.metadata()?;
            let same = !whole.short && (before.len(), before.mtime(), before.mtime_nsec()) == (after.len(), after.mtime(), after.mtime_nsec());
            Ok(if same { Sent::Whole } else { Sent::Changed })
        }
        Kind::Dir | Kind::Other => Ok(Sent::LeftOut),
    }
}

/// What `opened` opened; none where a link, or what is no folder, stands in
/// the way.
fn unless_link<T>(opened: io::Result<T>) -> io::Result<Option<T>> {
    match opened {
        Ok(opened) => Ok(Some(opened)),
        Err(err) if is_link_or_not_dir(&err) => Ok(None),
        Err(err) => Err(err),
    }
}

/// An entry's header. Its owner is left out: the sandbox's own is who
/// unpacks it.
fn header(kind: tar::EntryType, mode: u32, modified: u64, len: u64) -> tar::Header {
    let mut header = tar::Header::new_gnu();
    header.set_entry_type(kind);
    header.set_mode(mode);
    header.set_uid(0);
    header.set_gid(0);
    header.set_mtime(modified);
    header.set_size(len);
    header
}

/// Appends an entry, its name and a link's target as their bytes are. One too
/// long for the header goes whole in an entry of its own before it, as GNU
/// `tar` writes it, and the header holds a stand-in no reader uses. The `tar`
/// crate would have the header hold as much of the name as is UTF-8, and
/// refuses one that is not from its first byte.
fn append<W: Write>(tar: &mut tar::Builder<W>, header: &mut tar::Header, name: &[u8], target: Option<&[u8]>, data: impl Read) -> io::Result<()> {
    if let Some(target) = target {
        header.as_old_mut().linkname = field(tar, tar::EntryType::GNULongLink, target)?;
    }
    header.as_old_mut().name = field(tar, tar::EntryType::GNULongName, name)?;
    header.set_cksum();
    tar.append(header, data)
}

/// What a header's field of 100 bytes holds of `text`: all of it where it
/// fits, else a stand-in, `text` written to `tar` as a `long` entry.
fn field<W: Write>(tar: &mut tar::Builder<W>, long: tar::EntryType, text: &[u8]) -> io::Result<[u8; 100]> {
    let mut field = [0; 100];
    if let Some(whole) = field.get_mut(..text.len()) {
        whole.copy_from_slice(text);
        return Ok(field);
    }
    // The NUL that ends it is counted, as GNU `tar` does.
    let mut header = header(long, 0o644, 0, text.len() as u64 + 1);
    const LONG: &[u8] = b"././@LongLink";
    header.as_old_mut().name[..LONG.len()].copy_from_slice(LONG);
    header.set_cksum();
    tar.append(&header, text.chain(&b"\0"[..]))?;
    const STAND_IN: &[u8] = b"pill-long-name";
    field[..STAND_IN.len()].copy_from_slice(STAND_IN);
    Ok(field)
}

/// The folder packed, and the folders held open on the way to the last name:
/// names come a folder at a time, so few are opened twice. Past
/// [`OPEN_DIRS_MOST`] of them only the last is held, and those before it are
/// opened again for the next name.
struct Folders {
    root: Dir,
    open: Vec<(OsString, Dir)>,
    past: Option<Dir>,
}

impl Folders {
    /// The folder `parts` below the root, each part opened in the one
    /// before it, never through a link.
    fn reach(&mut self, parts: &[&OsStr]) -> io::Result<&Dir> {
        self.past = None;
        let shared = self.open.iter().zip(parts).take_while(|((name, _), part)| name == *part).count();
        self.open.truncate(shared);
        for part in &parts[shared..] {
            let next = at::open_dir(self.last(), part)?;
            if self.open.len() < OPEN_DIRS_MOST {
                self.open.push(((*part).to_owned(), next));
            } else {
                self.past = Some(next);
            }
        }
        Ok(self.last())
    }

    fn last(&self) -> &Dir {
        self.past.as_ref().or(self.open.last().map(|(_, dir)| dir)).unwrap_or(&self.root)
    }
}

/// A file read at the length its header says: what was added since is left,
/// and one cut short is made up with zeros, or every entry after it would be
/// read out of place.
struct Whole<'a> {
    file: &'a File,
    left: u64,
    short: bool,
}

impl Read for Whole<'_> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let most = usize::try_from(self.left).unwrap_or(usize::MAX).min(buf.len());
        if most == 0 {
            return Ok(0);
        }
        let mut n = if self.short { 0 } else { self.file.read(&mut buf[..most])? };
        if n == 0 {
            self.short = true;
            buf[..most].fill(0);
            n = most;
        }
        self.left -= n as u64;
        Ok(n)
    }
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::{PermissionsExt, symlink};
    use std::sync::atomic::{AtomicBool, Ordering};

    use super::*;

    /// [`super::pack`], at [`PACK_LEVEL`].
    fn pack(root: Dir, names: impl Iterator<Item = io::Result<Vec<u8>>>, out: impl Write) -> io::Result<Packed> {
        super::pack(root, names, PACK_LEVEL, out)
    }

    /// `len` bytes that do not compress.
    fn noise(len: usize) -> Vec<u8> {
        let mut x = 0x9e37_79b9_7f4a_7c15u64;
        std::iter::repeat_with(|| {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            x as u8
        })
        .take(len)
        .collect()
    }

    struct Scratch(PathBuf);

    impl Scratch {
        /// A folder `work` to pack, and `outside` beside it with a file of
        /// the same name as one in `work/sub`.
        fn new(name: &str) -> Scratch {
            let dir = std::env::temp_dir().join(format!("pill-sandbox-pack-{name}-{}", uuid::Uuid::new_v4().simple()));
            for (at, text) in [("work/a.txt", "a"), ("work/sub/f.txt", "inside"), ("work/sub/g.txt", "inside too"), ("outside/f.txt", "OUTSIDE"), ("outside/g.txt", "OUTSIDE")] {
                let at = dir.join(at);
                std::fs::create_dir_all(at.parent().unwrap()).unwrap();
                std::fs::write(at, text).unwrap();
            }
            Scratch(dir)
        }

        fn work(&self) -> PathBuf {
            self.0.join("work")
        }

        /// `work/sub` swapped for a link to `outside`.
        fn swap(&self) {
            std::fs::rename(self.work().join("sub"), self.work().join("moved")).unwrap();
            symlink(self.0.join("outside"), self.work().join("sub")).unwrap();
        }

        fn pack(&self, names: &[&str]) -> (Packed, Vec<Entry>) {
            self.pack_as(names, |_| {})
        }

        /// The level `names` are packed at.
        fn level(&self, names: &[&str]) -> flate2::Compression {
            level_of(at::open_path(&self.work()).unwrap(), names.iter().map(|name| Ok(name.as_bytes().to_vec()))).unwrap()
        }

        /// Writes `len` bytes at `name` in the folder packed.
        fn sized(&self, name: &str, len: u64) {
            File::create(self.work().join(name)).unwrap().set_len(len).unwrap();
        }

        /// Packs `names`, `before` run as each is asked for.
        fn pack_as(&self, names: &[&str], mut before: impl FnMut(&str)) -> (Packed, Vec<Entry>) {
            let mut out = Vec::new();
            let names = names.iter().map(|name| {
                before(name);
                Ok(name.as_bytes().to_vec())
            });
            let packed = pack(at::open_path(&self.work()).unwrap(), names, &mut out).unwrap();
            (packed, entries(&out))
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[derive(Debug, PartialEq)]
    struct Entry {
        path: String,
        kind: tar::EntryType,
        mode: u32,
        link: Option<PathBuf>,
        text: Vec<u8>,
    }

    fn entries(archive: &[u8]) -> Vec<Entry> {
        let mut tar = tar::Archive::new(flate2::read::GzDecoder::new(archive));
        tar.entries()
            .unwrap()
            .map(|entry| {
                let mut entry = entry.unwrap();
                let mut text = Vec::new();
                entry.read_to_end(&mut text).unwrap();
                Entry {
                    path: entry.path().unwrap().to_string_lossy().into_owned(),
                    kind: entry.header().entry_type(),
                    mode: entry.header().mode().unwrap(),
                    link: entry.link_name().unwrap().map(|l| l.into_owned()),
                    text,
                }
            })
            .collect()
    }

    fn texts(entries: &[Entry]) -> Vec<(&str, &str)> {
        entries.iter().map(|e| (e.path.as_str(), std::str::from_utf8(&e.text).unwrap())).collect()
    }

    #[test]
    fn files_and_links_are_sent_as_they_are() {
        let dir = Scratch::new("plain");
        let work = dir.work();
        std::fs::set_permissions(work.join("a.txt"), std::fs::Permissions::from_mode(0o755)).unwrap();
        std::fs::write(work.join("empty"), "").unwrap();
        let deep = format!("{}/{}", "d".repeat(120), "f".repeat(120));
        std::fs::create_dir(work.join("d".repeat(120))).unwrap();
        std::fs::write(work.join(&deep), "deep").unwrap();
        // Out of the folder, to nothing, and longer than a header holds.
        let far = format!("/nowhere/{}", "x".repeat(150));
        symlink("../outside/f.txt", work.join("link")).unwrap();
        symlink(&far, work.join("far")).unwrap();
        let (packed, sent) = dir.pack(&["./a.txt", "./empty", &format!("./{deep}"), "./sub/f.txt", "./link", "./far", ""]);
        assert!(packed.changed.is_empty() && packed.left_out == LeftOut::default(), "{packed:?}");
        assert_eq!(texts(&sent), [("a.txt", "a"), ("empty", ""), (deep.as_str(), "deep"), ("sub/f.txt", "inside"), ("link", ""), ("far", "")]);
        assert_eq!(sent[0].mode, 0o755);
        assert_eq!((sent[4].kind, sent[4].link.as_deref()), (tar::EntryType::Symlink, Some(Path::new("../outside/f.txt"))));
        assert_eq!((sent[5].kind, sent[5].link.as_deref()), (tar::EntryType::Symlink, Some(Path::new(&far))));
    }

    /// Packed at [`PACK_LEVEL`], it is a gzipped tar like any other: the
    /// `tar` a sandbox unpacks it with gives back every byte, of what
    /// compresses and of what does not, which comes out hardly larger.
    #[test]
    fn a_pack_at_its_level_unpacks_whole_with_tar() {
        let dir = Scratch::new("level");
        let text = "the same line, over and over\n".repeat(40_000);
        let mut x = 0x9e37_79b9_7f4a_7c15u64;
        let noise: Vec<u8> = (0..1_500_000)
            .map(|_| {
                x ^= x << 13;
                x ^= x >> 7;
                x ^= x << 17;
                x as u8
            })
            .collect();
        std::fs::write(dir.work().join("text"), &text).unwrap();
        std::fs::write(dir.work().join("noise"), &noise).unwrap();
        let mut out = Vec::new();
        let names = ["./text", "./sub/f.txt", "./noise"].map(|name| Ok(name.as_bytes().to_vec()));
        let packed = pack(at::open_path(&dir.work()).unwrap(), names.into_iter(), &mut out).unwrap();
        assert!(packed.changed.is_empty() && packed.left_out == LeftOut::default(), "{packed:?}");
        // RFC 1952: a gzip member, deflated, by neither the fastest algorithm
        // (4, level 1 alone) nor the slowest (2).
        assert_eq!((&out[..3], out[8]), (&[0x1f, 0x8b, 8][..], 0));
        // The text to a hundredth, the noise at most 1% over: level 1 is 5.5%.
        assert!(out.len() < noise.len() + noise.len() / 100 + text.len() / 100, "{} bytes", out.len());
        let (archive, to) = (dir.0.join("level.tgz"), dir.0.join("unpacked"));
        std::fs::write(&archive, &out).unwrap();
        std::fs::create_dir(&to).unwrap();
        assert!(std::process::Command::new("tar").arg("-xzf").arg(&archive).arg("-C").arg(&to).status().unwrap().success());
        assert!(std::fs::read(to.join("text")).unwrap() == text.as_bytes() && std::fs::read(to.join("noise")).unwrap() == noise);
        assert_eq!(std::fs::read(to.join("sub/f.txt")).unwrap(), b"inside");
    }

    /// A folder of files compressed already is stored, not compressed again: a
    /// gzipped tar all the same, that `tar` and any other reader gives back
    /// whole, hardly larger than its files.
    #[test]
    fn what_is_compressed_already_is_stored_and_unpacks_whole() {
        let dir = Scratch::new("stored");
        let (big, small) = (noise(1_500_000), noise(300_000));
        let text = "the same line, over and over\n".repeat(10_000);
        for (name, body) in [("app.tgz", big.as_slice()), ("sub/hero.WebP", &small), ("notes.txt", text.as_bytes())] {
            std::fs::write(dir.work().join(name), body).unwrap();
        }
        let listed = ["./app.tgz", "./notes.txt", "./sub/hero.WebP", "./sub/f.txt"];
        let level = dir.level(&listed);
        assert_eq!(level, flate2::Compression::none());
        let mut out = Vec::new();
        let names = listed.map(|name| Ok(name.as_bytes().to_vec()));
        let packed = super::pack(at::open_path(&dir.work()).unwrap(), names.into_iter(), level, &mut out).unwrap();
        assert!(packed.changed.is_empty() && packed.left_out == LeftOut::default(), "{packed:?}");
        // RFC 1952: a gzip member, deflated; RFC 1951: its first block stored.
        assert_eq!((&out[..3], (out[10] >> 1) & 3), (&[0x1f, 0x8b, 8][..], 0));
        let whole = big.len() + small.len() + text.len();
        assert!(out.len() > whole && out.len() < whole + whole / 256 + 5 * ENTRY_MOST as usize, "{} bytes of {whole}", out.len());
        let sent = entries(&out);
        assert_eq!(sent.iter().map(|entry| entry.path.as_str()).collect::<Vec<_>>(), ["app.tgz", "notes.txt", "sub/hero.WebP", "sub/f.txt"]);
        assert!(sent[0].text == big && sent[1].text == text.as_bytes() && sent[2].text == small && sent[3].text == b"inside");
        let (archive, to) = (dir.0.join("stored.tgz"), dir.0.join("unpacked"));
        std::fs::write(&archive, &out).unwrap();
        std::fs::create_dir(&to).unwrap();
        assert!(std::process::Command::new("tar").arg("-xzf").arg(&archive).arg("-C").arg(&to).status().unwrap().success());
        assert!(std::fs::read(to.join("app.tgz")).unwrap() == big && std::fs::read(to.join("sub/hero.WebP")).unwrap() == small);
        assert!(std::fs::read(to.join("notes.txt")).unwrap() == text.as_bytes());
    }

    /// Stored only from [`STORE_LEAST`] on, where three quarters of the bytes
    /// are in files compressed already, and where it is sure to fit.
    #[test]
    fn a_folder_is_stored_only_where_that_is_worth_it() {
        let dir = Scratch::new("worth");
        let stored = |names: &[&str]| {
            let level = dir.level(names);
            assert!(level == PACK_LEVEL || level == flate2::Compression::none(), "{level:?}");
            level != PACK_LEVEL
        };
        dir.sized("code.rs", 8 * STORE_LEAST);
        assert!(!stored(&["./code.rs", "./sub/f.txt"]), "source");
        assert!(!stored(&[]), "nothing");
        // From the least on, and not a byte before.
        dir.sized("a.zip", STORE_LEAST - 1);
        assert!(!stored(&["./a.zip"]));
        dir.sized("a.zip", STORE_LEAST);
        assert!(stored(&["./a.zip", ""]));
        // From three quarters on, and not a byte before.
        dir.sized("a.zip", 3 * STORE_LEAST);
        dir.sized("b.txt", STORE_LEAST);
        assert!(stored(&["./a.zip", "./b.txt"]));
        dir.sized("b.txt", STORE_LEAST + 1);
        assert!(!stored(&["./a.zip", "./b.txt"]));
        // One that is past the most a sandbox is sent as it is may fit compressed.
        dir.sized("a.zip", pill_proto::sandbox_jobs::SANDBOX_ARCHIVE_MOST - 4 * STORE_LEAST);
        assert!(stored(&["./a.zip"]));
        dir.sized("a.zip", pill_proto::sandbox_jobs::SANDBOX_ARCHIVE_MOST - STORE_LEAST);
        assert!(!stored(&["./a.zip"]));
        dir.sized("a.zip", 1 << 40);
        assert!(!stored(&["./a.zip"]));
    }

    /// What is not sent is not counted: nothing is looked at through a link nor
    /// out of the folder, and a name not there is left for the pack to say.
    #[test]
    fn what_is_not_a_file_in_the_folder_says_nothing_of_the_level() {
        let dir = Scratch::new("uncounted");
        std::fs::write(dir.0.join("outside/big.zip"), noise(2 << 20)).unwrap();
        symlink("../outside/big.zip", dir.work().join("link.zip")).unwrap();
        symlink("../outside", dir.work().join("out")).unwrap();
        std::fs::create_dir(dir.work().join("folder.zip")).unwrap();
        let whole = dir.0.join("outside/big.zip");
        let uncounted = ["./link.zip", "./out/big.zip", "./../outside/big.zip", whole.to_str().unwrap(), "./folder.zip", "./gone.zip", "./gone/a.zip", "./a.txt/a.zip"];
        assert_eq!(dir.level(&uncounted), PACK_LEVEL);
        // Nor do they keep what is there from being counted.
        dir.sized("in.zip", STORE_LEAST);
        assert_eq!(dir.level(&[&uncounted[..], &["./in.zip"]].concat()), flate2::Compression::none());
        // A list that cannot be read is no list.
        let broken = [Ok(b"./in.zip".to_vec()), Err(io::Error::other("torn"))];
        assert_eq!(level_of(at::open_path(&dir.work()).unwrap(), broken.into_iter()).unwrap_err().to_string(), "torn");
    }

    #[test]
    fn a_file_is_known_for_compressed_by_its_ending_in_any_case() {
        for name in ["a.tgz", "a.tar.gz", "a.gz", "a.zst", "a.tar.zst", "a.xz", "a.bz2", "a.zip", "a.7z", "a.mp4", "a.mov", "a.mkv", "a.webm", "a.webp", "a.jpg", "a.jpeg", "a.png", "a.avif", "a.woff2", "a.mp3", "a.m4a", "a.aac", "a.ogg", "a.flac", "a.br", "A.TAR.GZ", "photo.JPeG"] {
            assert!(is_compressed(OsStr::new(name)), "{name}");
        }
        for name in ["a.rs", "a.tar", "a.svg", "a.woff", "zip", ".gz", "a.zip.txt", "a.zipx", "agz", "a."] {
            assert!(!is_compressed(OsStr::new(name)), "{name}");
        }
        assert!(is_compressed(OsStr::from_bytes(b"\xff.zip")) && !is_compressed(OsStr::from_bytes(b"a.\xff")));
    }

    /// The race this program is for: a folder swapped for a link after the
    /// names were listed, before any file in it is opened and between two.
    #[test]
    fn a_folder_swapped_for_a_link_sends_nothing_from_where_it_leads() {
        let dir = Scratch::new("before");
        let (packed, sent) = dir.pack_as(&["./a.txt", "./sub/f.txt", "./sub/g.txt"], |name| {
            if name == "./sub/f.txt" {
                dir.swap();
            }
        });
        assert_eq!(texts(&sent), [("a.txt", "a")]);
        assert_eq!(packed.left_out, LeftOut { count: 2, first: Some(b"./sub/f.txt".to_vec()) });

        // The folder it held open is still the one it listed.
        let dir = Scratch::new("between");
        let (packed, sent) = dir.pack_as(&["./sub/f.txt", "./sub/g.txt"], |name| {
            if name == "./sub/g.txt" {
                dir.swap();
            }
        });
        assert_eq!(texts(&sent), [("sub/f.txt", "inside"), ("sub/g.txt", "inside too")]);
        assert_eq!(packed.left_out, LeftOut::default());
    }

    /// As a writer beside it would: the folder and the link change places
    /// over and over while it packs.
    #[test]
    fn a_folder_swapped_over_and_over_never_sends_what_is_outside() {
        let dir = Scratch::new("racing");
        let (work, stop) = (dir.work(), AtomicBool::new(false));
        symlink(dir.0.join("outside"), work.join("link")).unwrap();
        let (mut inside, mut left_out) = (0, 0);
        std::thread::scope(|scope| {
            scope.spawn(|| {
                let (sub, link, moved) = (work.join("sub"), work.join("link"), work.join("moved"));
                while !stop.load(Ordering::Relaxed) {
                    std::fs::rename(&sub, &moved).unwrap();
                    std::fs::rename(&link, &sub).unwrap();
                    std::fs::rename(&sub, &link).unwrap();
                    std::fs::rename(&moved, &sub).unwrap();
                }
            });
            let until = std::time::Instant::now() + std::time::Duration::from_secs(30);
            let mut tries = 0;
            while (tries < 2_000 || inside == 0 || left_out == 0) && std::time::Instant::now() < until {
                tries += 1;
                let mut out = Vec::new();
                // Between two swaps the name is not there at all: that pack
                // fails, sending nothing.
                let Ok(packed) = pack(at::open_path(&work).unwrap(), [Ok(b"./sub/f.txt".to_vec())].into_iter(), &mut out) else { continue };
                left_out += packed.left_out.count;
                for entry in entries(&out) {
                    if entry.text != b"inside" {
                        stop.store(true, Ordering::Relaxed);
                        panic!("sent from outside: {entry:?}");
                    }
                    inside += 1;
                }
            }
            stop.store(true, Ordering::Relaxed);
        });
        assert!(inside > 0 && left_out > 0, "the race was never met: {inside} sent, {left_out} left out");
    }

    #[test]
    fn names_that_lead_out_or_are_no_files_are_left_out() {
        let dir = Scratch::new("names");
        let work = dir.work();
        symlink(dir.0.join("outside"), work.join("out")).unwrap();
        let pipe = std::ffi::CString::new(work.join("pipe").as_os_str().as_bytes()).unwrap();
        // SAFETY: a NUL-terminated path.
        assert_eq!(unsafe { libc::mkfifo(pipe.as_ptr(), 0o600) }, 0);
        let whole = dir.0.join("outside/f.txt");
        let bad = ["./../outside/f.txt", "./sub/../../outside/f.txt", whole.to_str().unwrap(), "./out/f.txt", "./a.txt/f.txt", "./sub", "./pipe", "./sub//f.txt", "./"];
        let (packed, sent) = dir.pack(&bad);
        assert!(sent.is_empty(), "{sent:?}");
        assert_eq!(packed.left_out, LeftOut { count: bad.len(), first: Some(bad[0].as_bytes().to_vec()) });
    }

    #[test]
    fn a_name_no_longer_there_fails_the_pack_naming_it() {
        let dir = Scratch::new("gone");
        for name in ["./gone.txt", "./gone/f.txt"] {
            let err = pack(at::open_path(&dir.work()).unwrap(), [Ok(name.as_bytes().to_vec())].into_iter(), io::sink()).unwrap_err();
            assert_eq!(err.kind(), io::ErrorKind::NotFound);
            assert!(err.to_string().starts_with(name), "{err}");
        }
    }

    /// An archive that does `then` to a file as the file's entry begins.
    struct Meddling<F: FnMut()> {
        out: Vec<u8>,
        then: Option<F>,
    }

    impl<F: FnMut()> Write for Meddling<F> {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            if let Some(mut then) = self.then.take() {
                then();
            }
            self.out.write(buf)
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    /// A file added to or cut short as it is read is said to have changed,
    /// its entry as long as its header says and the next one in its place.
    #[test]
    fn a_file_changed_as_it_is_read_is_said_and_the_archive_stays_whole() {
        for grows in [true, false] {
            let dir = Scratch::new("changing");
            let big = dir.work().join("big");
            // Past what is held back before the archive is first written to.
            let mut seed = 7u64;
            let noise: Vec<u8> = std::iter::repeat_with(|| {
                seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
                (seed >> 33) as u8
            })
            .take(2 << 20)
            .collect();
            std::fs::write(&big, &noise).unwrap();
            let mut out = Meddling {
                out: Vec::new(),
                then: Some(|| {
                    if grows {
                        std::fs::OpenOptions::new().append(true).open(&big).unwrap().write_all(b"more").unwrap();
                    } else {
                        std::fs::OpenOptions::new().write(true).open(&big).unwrap().set_len(1).unwrap();
                    }
                }),
            };
            let packed = pack(at::open_path(&dir.work()).unwrap(), [Ok(b"./big".to_vec()), Ok(b"./a.txt".to_vec())].into_iter(), &mut out).unwrap();
            assert_eq!(packed.changed, [b"./big".to_vec()], "grows: {grows}");
            let sent = entries(&out.out);
            assert_eq!(sent[0].text.len(), noise.len());
            assert_eq!(sent[0].text == noise, grows);
            assert_eq!((sent[1].path.as_str(), sent[1].text.as_slice()), ("a.txt", &b"a"[..]));
        }
    }

    /// A name, or a link's target, past what a header holds and not UTF-8
    /// from its first byte is sent as it is; so is one of just that length.
    #[cfg(target_os = "linux")] // a Mac's disk refuses such a name
    #[test]
    fn a_long_name_that_is_not_utf8_is_sent_byte_for_byte() {
        let dir = Scratch::new("raw");
        let raw = |len: usize, with: u8| [vec![0xff], vec![with; len - 1]].concat();
        let (file, link, most, target) = (raw(120, b'f'), raw(130, b'l'), raw(100, b'm'), raw(140, b't'));
        let at = |name: &[u8]| dir.work().join(OsStr::from_bytes(name));
        std::fs::write(at(&file), "long").unwrap();
        std::fs::write(at(&most), "most").unwrap();
        symlink(OsStr::from_bytes(&target), at(&link)).unwrap();
        let mut out = Vec::new();
        let names = [&file, &link, &most].map(|name| Ok([b"./", name.as_slice()].concat()));
        let packed = pack(at::open_path(&dir.work()).unwrap(), names.into_iter(), &mut out).unwrap();
        assert!(packed.changed.is_empty() && packed.left_out == LeftOut::default(), "{packed:?}");

        let mut tar = tar::Archive::new(flate2::read::GzDecoder::new(&out[..]));
        let mut sent = Vec::new();
        for entry in tar.entries().unwrap() {
            let mut entry = entry.unwrap();
            let mut text = String::new();
            entry.read_to_string(&mut text).unwrap();
            sent.push((entry.path_bytes().into_owned(), entry.link_name_bytes().map(|l| l.into_owned()), text));
        }
        assert_eq!(sent, [(file.clone(), None, "long".to_owned()), (link.clone(), Some(target.clone()), String::new()), (most.clone(), None, "most".to_owned())]);

        // And the machine's own `tar`, as a sandbox unpacks it.
        let to = dir.0.join("unpacked");
        std::fs::create_dir(&to).unwrap();
        std::fs::write(dir.0.join("raw.tgz"), &out).unwrap();
        assert!(std::process::Command::new("tar").arg("-xzf").arg(dir.0.join("raw.tgz")).arg("-C").arg(&to).status().unwrap().success());
        assert_eq!(std::fs::read(to.join(OsStr::from_bytes(&file))).unwrap(), b"long");
        assert_eq!(std::fs::read(to.join(OsStr::from_bytes(&most))).unwrap(), b"most");
        assert_eq!(std::fs::read_link(to.join(OsStr::from_bytes(&link))).unwrap().as_os_str().as_bytes(), target);
        assert_eq!(std::fs::read_dir(&to).unwrap().count(), 3);
    }

    /// Folders past the most held open: each name is still read from its own,
    /// whichever came before it.
    #[test]
    fn a_path_deeper_than_the_folders_held_open_is_sent() {
        let dir = Scratch::new("deep");
        let deep = |last: &str| format!("{}{last}", "d/".repeat(OPEN_DIRS_MOST + 10));
        let names = [deep("one/f.txt"), deep("one/g.txt"), deep("two/f.txt"), "sub/f.txt".to_owned(), deep("f.txt")];
        for name in &names {
            let at = dir.work().join(name);
            std::fs::create_dir_all(at.parent().unwrap()).unwrap();
            std::fs::write(at, name).unwrap();
        }
        let (packed, sent) = dir.pack(&names.each_ref().map(String::as_str));
        assert!(packed.changed.is_empty() && packed.left_out == LeftOut::default(), "{packed:?}");
        assert_eq!(texts(&sent), names.each_ref().map(|name| (name.as_str(), name.as_str())));

        let mut folders = Folders { root: at::open_path(&dir.work()).unwrap(), open: Vec::new(), past: None };
        for name in &names {
            let parts: Vec<&OsStr> = Path::new(name).parent().unwrap().iter().collect();
            folders.reach(&parts).unwrap();
            assert_eq!((folders.open.len(), folders.past.is_some()), (parts.len().min(OPEN_DIRS_MOST), parts.len() > OPEN_DIRS_MOST), "{name}");
        }

        // Never through a link there either.
        let last = dir.work().join(deep("one"));
        std::fs::remove_dir_all(&last).unwrap();
        symlink(dir.0.join("outside"), &last).unwrap();
        let (packed, sent) = dir.pack(&[&names[0]]);
        assert!(sent.is_empty() && packed.left_out.count == 1, "{sent:?} {packed:?}");
    }

    #[test]
    fn the_nodes_program_is_always_a_full_path() {
        let of = |exe: Option<&str>, there: bool| program_of(exe.map(PathBuf::from), |_| there);
        assert_eq!(of(Some("/opt/pill/pill-node"), true), Path::new("/opt/pill/pill-node"));
        // Replaced by an update as it ran; and one really named so.
        assert_eq!(of(Some("/opt/pill/pill-node (deleted)"), false), Path::new("/opt/pill/pill-node"));
        assert_eq!(of(Some("/opt/pill/pill-node (deleted)"), true), Path::new("/opt/pill/pill-node (deleted)"));
        // Not known: nothing `sh` would look for on the `PATH`.
        for unknown in [of(None, false), of(Some("pill-node"), true)] {
            assert_eq!(unknown, Path::new(UNAVAILABLE));
            assert!(unknown.is_absolute() && !unknown.exists());
        }
        assert_eq!(program(), std::env::current_exe().unwrap());
    }

    #[test]
    fn names_left_out_are_said_on_one_line() {
        let mut left_out = LeftOut::default();
        assert_eq!(left_out.said(), None);
        left_out.add(b"./sub/f\n.txt".to_vec());
        assert_eq!(left_out.said().unwrap(), "1 file was not sent, reached through a link or no longer a file: ./sub/f?.txt");
        left_out.add(b"./b.txt".to_vec());
        assert_eq!(left_out.said().unwrap(), "2 files were not sent, reached through a link or no longer files, first: ./sub/f?.txt");
    }

    #[test]
    fn a_name_is_shown_on_one_line() {
        assert_eq!(shown(b"./a\r\x1b[2J\xffb"), "./a??[2J\u{fffd}b");
    }
}
