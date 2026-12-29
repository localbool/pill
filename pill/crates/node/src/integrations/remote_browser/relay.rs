//! The way from Agent Browser to its Chrome on macOS: a port of the node's own
//! ([`Relay`]), and the file Agent Browser reads it from ([`Told`]).
//!
//! What connects to that port is in the browser's sandbox, and so may be what
//! answers behind it: a page that took the browser over holds both ends. So
//! what it may have of the node is little: [`CARRIED_MOST`] connections at
//! once, each two threads and two descriptors, none kept past its session.
//! And the file is written in a folder it writes too, whose path it named: so
//! no part of that path is ever gone through twice, nor any link on it.
//!
//! None of it is macOS's own but whose a connection is, which is `macos.rs`'s
//! to say; so it is tried on every Unix.

use std::ffi::{CStr, CString};
use std::io::{ErrorKind, Read, Write};
use std::net::{Ipv4Addr, Shutdown, SocketAddr, TcpListener, TcpStream};
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use std::os::unix::ffi::OsStrExt;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

/// The most connections one session's relay carries at once. (Agent Browser
/// keeps one, and has a few more for a moment as its browser starts.)
pub(super) const CARRIED_MOST: usize = 16;

/// How long what is sent may wait to be taken: one that takes nothing is let go.
const TAKEN_WITHIN: Duration = Duration::from_secs(30);

/// How often a connection nothing comes over is looked at, and how long it is
/// kept so: as long as a browser nobody drives is.
const LOOKED_AT: Duration = Duration::from_secs(60);

/// A port of the node's own on this machine, each connection to it carried to
/// where `to` leads. All of it ends with this.
#[derive(Debug)]
pub(super) struct Relay {
    pub(super) port: u16,
    carried: Arc<Carried>,
}

/// What a relay carries now.
#[derive(Debug, Default)]
struct Carried {
    /// Taken from before a connection has a thread until after it has none.
    places: AtomicUsize,
    /// Both ends of each. None once the relay is over.
    open: Mutex<Option<Vec<[Arc<TcpStream>; 2]>>>,
}

impl Carried {
    fn open(&self) -> MutexGuard<'_, Option<Vec<[Arc<TcpStream>; 2]>>> {
        self.open.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn over(&self) -> bool {
        self.open().is_none()
    }
}

/// One connection's place, until it is dropped.
struct Place(Arc<Carried>);

impl Place {
    fn take(carried: &Arc<Carried>) -> Option<Place> {
        // (Taken first, so it is given back however this goes.)
        let before = carried.places.fetch_add(1, Ordering::SeqCst);
        let place = Place(carried.clone());
        (before < CARRIED_MOST).then_some(place)
    }
}

impl Drop for Place {
    fn drop(&mut self) {
        self.0.places.fetch_sub(1, Ordering::SeqCst);
    }
}

impl Relay {
    /// `to`: a connection to what is behind it, already known to be answered by
    /// what it is for. None, and the one that asked is sent nothing and let go.
    pub(super) fn new(to: impl Fn() -> Option<TcpStream> + Send + Sync + 'static) -> std::io::Result<Relay> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
        let carried = Arc::new(Carried { open: Mutex::new(Some(Vec::new())), ..Carried::default() });
        let relay = Relay { port: listener.local_addr()?.port(), carried: carried.clone() };
        let to = Arc::new(to);
        std::thread::Builder::new().name("browser-debugger".into()).spawn(move || {
            for from in listener.incoming() {
                if carried.over() {
                    return;
                }
                let Ok(from) = from else {
                    std::thread::sleep(Duration::from_millis(50));
                    continue;
                };
                // One too many is let go here, before it has a thread.
                let Some(place) = Place::take(&carried) else { continue };
                let to = to.clone();
                let _ = std::thread::Builder::new().name("browser-debugger-in".into()).spawn(move || carry(from, &*to, &place));
            }
        })?;
        Ok(relay)
    }

    /// Ends it, and every connection it carries: none is made after.
    pub(super) fn end(&self) {
        let Some(open) = self.carried.open().take() else { return };
        for end in open.iter().flatten() {
            let _ = end.shutdown(Shutdown::Both);
        }
        // So the one that accepts looks.
        let _ = TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, self.port)), Duration::from_secs(1));
    }
}

impl Drop for Relay {
    fn drop(&mut self) {
        self.end();
    }
}

/// Carries `from` to where `to` leads and back, until either end is done.
fn carry(from: TcpStream, to: &dyn Fn() -> Option<TcpStream>, place: &Place) {
    let Some(to) = to() else { return };
    let ready = |end: &TcpStream| end.set_nodelay(true).and_then(|()| end.set_read_timeout(Some(LOOKED_AT))).and_then(|()| end.set_write_timeout(Some(TAKEN_WITHIN)));
    if ready(&from).and_then(|()| ready(&to)).is_err() {
        return;
    }
    let (from, to) = (Arc::new(from), Arc::new(to));
    match place.0.open().as_mut() {
        Some(open) => open.push([from.clone(), to.clone()]),
        // It ended meanwhile.
        None => return,
    }
    let last = Mutex::new(Instant::now());
    std::thread::scope(|scope| {
        let back = std::thread::Builder::new().name("browser-debugger-out".into()).spawn_scoped(scope, || pass(&to, &from, &last));
        if back.is_ok() {
            pass(&from, &to, &last);
        }
    });
    if let Some(open) = place.0.open().as_mut() {
        open.retain(|[kept, _]| !Arc::ptr_eq(kept, &from));
    }
}

/// What comes from `from`, to `to`, until there is no more, `to` takes none or
/// nothing has come from either for as long as a browser is kept.
fn pass(mut from: &TcpStream, mut to: &TcpStream, last: &Mutex<Instant>) {
    let last = || last.lock().unwrap_or_else(PoisonError::into_inner);
    let mut piece = vec![0u8; 16 << 10];
    loop {
        match from.read(&mut piece) {
            Ok(0) => break,
            Ok(read) => {
                *last() = Instant::now();
                if to.write_all(&piece[..read]).is_err() {
                    break;
                }
            }
            Err(err) if err.kind() == ErrorKind::Interrupted => {}
            Err(err) if matches!(err.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) && last().elapsed() < super::IDLE => {}
            Err(_) => break,
        }
    }
    let _ = (from.shutdown(Shutdown::Both), to.shutdown(Shutdown::Both));
}

/// Where Agent Browser makes the folder of the browser it starts.
const PROFILE_FOLDER: &str = "agent-browser-chrome-";

/// The file in it that says where the browser is reached, and what it is
/// written as until it is whole.
const TOLD: &CStr = c"DevToolsActivePort";
const TELLING: &CStr = c"DevToolsActivePort.pill";

/// The folder of a browser Agent Browser is starting, held open: what is in
/// there may put another at its name, and it is still this one that is written.
#[derive(Debug)]
pub(super) struct Told(OwnedFd);

impl Told {
    /// The folder `said` (by the browser's own arguments, which are whatever
    /// started it chose) where it is one Agent Browser made itself, right in
    /// its temporary folder `tmp`. Of `said` its last name alone is used, and
    /// only as a name in `tmp`: a folder there and no link, whatever is at the
    /// rest of that path by now.
    pub(super) fn folder(tmp: &Path, said: &Path) -> Option<Told> {
        let name = said.file_name().filter(|name| name.as_bytes().starts_with(PROFILE_FOLDER.as_bytes()))?;
        // (`tmp` is in a folder nothing held writes in.)
        let tmp = std::fs::canonicalize(tmp).ok()?;
        if std::fs::canonicalize(said.parent()?).ok()? != tmp {
            return None;
        }
        let folder = libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC;
        let (tmp, name) = (CString::new(tmp.as_os_str().as_bytes()).ok()?, CString::new(name.as_bytes()).ok()?);
        let owned = |fd: libc::c_int| {
            // SAFETY: a descriptor just made, owned here alone.
            (fd >= 0).then(|| unsafe { OwnedFd::from_raw_fd(fd) })
        };
        // SAFETY: open(2) and openat(2) of NUL-terminated names, the second one
        // name with no `/` in it.
        unsafe {
            let tmp = owned(libc::open(tmp.as_ptr(), folder))?;
            owned(libc::openat(tmp.as_raw_fd(), name.as_ptr(), folder)).map(Told)
        }
    }

    /// Whether anything is there already, a link to nothing too.
    pub(super) fn already(&self) -> bool {
        // SAFETY: a zeroed `stat` is a valid value to fill, of a name in a
        // folder held open.
        unsafe {
            let mut stat: libc::stat = std::mem::zeroed();
            libc::fstatat(self.0.as_raw_fd(), TOLD.as_ptr(), &mut stat, libc::AT_SYMLINK_NOFOLLOW) == 0
        }
    }

    /// Writes `text` there, whole or not at all, through no link.
    pub(super) fn say(&self, text: &str) -> Option<()> {
        let dir = self.0.as_raw_fd();
        // SAFETY: unlinkat(2), openat(2) and renameat(2) of NUL-terminated
        // names in a folder held open; the descriptor is owned here alone.
        unsafe {
            libc::unlinkat(dir, TELLING.as_ptr(), 0);
            let file = libc::openat(dir, TELLING.as_ptr(), libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL | libc::O_NOFOLLOW | libc::O_CLOEXEC, 0o600 as libc::c_uint);
            let mut file = (file >= 0).then(|| std::fs::File::from_raw_fd(file))?;
            file.write_all(text.as_bytes()).ok()?;
            (libc::renameat(dir, TELLING.as_ptr(), dir, TOLD.as_ptr()) == 0).then_some(())
        }
    }
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::symlink;
    use std::path::PathBuf;
    use std::sync::atomic::AtomicBool;

    use super::*;

    fn connect(port: u16) -> TcpStream {
        let stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
        stream.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
        stream
    }

    /// Whether the other end lets go, having sent nothing.
    fn let_go(mut stream: &TcpStream) -> bool {
        match stream.read(&mut [0u8; 8]) {
            Ok(read) => read == 0,
            Err(err) => err.kind() == ErrorKind::ConnectionReset,
        }
    }

    /// A browser's port, which says back what it is sent; and what it got.
    fn echo() -> (u16, Arc<Mutex<Vec<u8>>>) {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let (port, got) = (listener.local_addr().unwrap().port(), Arc::<Mutex<Vec<u8>>>::default());
        let all = got.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let (mut stream, got) = (stream.unwrap(), all.clone());
                std::thread::spawn(move || {
                    let mut piece = [0u8; 1024];
                    while let Ok(read) = stream.read(&mut piece)
                        && read > 0
                    {
                        got.lock().unwrap().extend_from_slice(&piece[..read]);
                        if stream.write_all(&piece[..read]).is_err() {
                            return;
                        }
                    }
                });
            }
        });
        (port, got)
    }

    fn said_back(mut stream: &TcpStream, text: &[u8]) -> bool {
        let mut said = vec![0u8; text.len()];
        stream.write_all(text).is_ok() && stream.read_exact(&mut said).is_ok() && said == text
    }

    /// No more than so many are carried at once, however many are asked for:
    /// the rest are let go with no thread of theirs, and a place that is free
    /// again is another's.
    #[test]
    fn a_relay_carries_so_many_and_lets_the_rest_go() {
        let (port, _) = echo();
        let made = Arc::new(AtomicUsize::new(0));
        let relay = Relay::new({
            let made = made.clone();
            move || {
                made.fetch_add(1, Ordering::SeqCst);
                TcpStream::connect((Ipv4Addr::LOCALHOST, port)).ok()
            }
        })
        .unwrap();
        let mut carried: Vec<TcpStream> = (0..CARRIED_MOST).map(|_| connect(relay.port)).collect();
        for stream in &carried {
            assert!(said_back(stream, b"one of those carried"));
        }
        for _ in 0..200 {
            assert!(let_go(&connect(relay.port)), "one too many is let go");
        }
        assert_eq!((made.load(Ordering::SeqCst), relay.carried.places.load(Ordering::SeqCst)), (CARRIED_MOST, CARRIED_MOST));
        assert!(carried.iter().all(|stream| said_back(stream, b"and none of those are")));
        carried.pop();
        let since = Instant::now();
        while !said_back(&connect(relay.port), b"another") {
            assert!(since.elapsed() < Duration::from_secs(10), "its place is free again");
        }
    }

    /// Where what answers is not known to be the browser, nothing asked is ever
    /// sent on; asked again each time, so one that takes the port over later is
    /// sent nothing either.
    #[test]
    fn a_relay_sends_nothing_to_what_is_not_known() {
        let (port, got) = echo();
        let ours = Arc::new(AtomicBool::new(true));
        let relay = Relay::new({
            let ours = ours.clone();
            move || {
                let stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).ok()?;
                ours.load(Ordering::SeqCst).then_some(stream)
            }
        })
        .unwrap();
        assert!(said_back(&connect(relay.port), b"to the browser"));
        ours.store(false, Ordering::SeqCst);
        for _ in 0..20 {
            let mut stream = connect(relay.port);
            let _ = stream.write_all(b"to another");
            assert!(let_go(&stream));
        }
        assert_eq!(*got.lock().unwrap(), b"to the browser");
    }

    /// Its end is that of all it carries, and of its port; one still being made
    /// then is never carried.
    #[test]
    fn a_relay_that_ends_ends_all_it_carries() {
        let (port, got) = echo();
        let (wait, waited) = (Arc::new(AtomicBool::new(false)), Arc::new(AtomicBool::new(false)));
        let relay = Relay::new({
            let (wait, waited) = (wait.clone(), waited.clone());
            move || {
                while wait.load(Ordering::SeqCst) {
                    waited.store(true, Ordering::SeqCst);
                    std::thread::sleep(Duration::from_millis(1));
                }
                TcpStream::connect((Ipv4Addr::LOCALHOST, port)).ok()
            }
        })
        .unwrap();
        let (one, two) = (connect(relay.port), connect(relay.port));
        assert!(said_back(&one, b"1") && said_back(&two, b"2"));
        wait.store(true, Ordering::SeqCst);
        let mut late = connect(relay.port);
        late.write_all(b"late").unwrap();
        while !waited.load(Ordering::SeqCst) {
            std::thread::sleep(Duration::from_millis(1));
        }
        let (at, carried) = (relay.port, relay.carried.clone());
        drop(relay);
        assert!(let_go(&one) && let_go(&two));
        wait.store(false, Ordering::SeqCst);
        assert!(let_go(&late));
        let since = Instant::now();
        while carried.places.load(Ordering::SeqCst) > 0 || TcpStream::connect((Ipv4Addr::LOCALHOST, at)).is_ok() {
            assert!(since.elapsed() < Duration::from_secs(10), "no thread of its is left, nor its port");
            std::thread::sleep(Duration::from_millis(1));
        }
        assert_eq!(got.lock().unwrap().len(), 2);
    }

    /// Where a browser is reached is said in its own folder, right in Agent
    /// Browser's temporary one, and nowhere a link leads: not one in the middle
    /// of the path it says, not one at its end, not one put there after it was
    /// looked at.
    #[test]
    fn where_a_browser_is_reached_is_said_through_no_link() {
        let dir = std::env::temp_dir().join(format!("pill-told-{}", uuid::Uuid::new_v4().simple()));
        let (tmp, theirs) = (dir.join("t"), dir.join("theirs"));
        let own = "agent-browser-chrome-1";
        for made in [tmp.join(own), theirs.join(own), tmp.join("other"), tmp.join(own).join(own)] {
            std::fs::create_dir_all(made).unwrap();
        }
        let written = |at: PathBuf| std::fs::read_to_string(at.join("DevToolsActivePort")).ok();
        let nowhere_else = || std::fs::read_dir(theirs.join(own)).unwrap().count() == 0 && std::fs::read_dir(&theirs).unwrap().count() == 1;

        // A link on the way to it, to its own folder's name in another.
        symlink(&theirs, tmp.join("hop")).unwrap();
        assert!(Told::folder(&tmp, &tmp.join("hop").join(own)).is_none());
        // And one that leads back, so the path's folder is the right one as it
        // is looked at: its last name alone is used, whatever the link is by
        // then.
        symlink(&tmp, tmp.join("back")).unwrap();
        let told = Told::folder(&tmp, &tmp.join("back").join(own)).unwrap();
        std::fs::remove_file(tmp.join("back")).unwrap();
        symlink(&theirs, tmp.join("back")).unwrap();
        assert!(!told.already());
        told.say("1").unwrap();
        assert_eq!(written(tmp.join(own)).as_deref(), Some("1"));
        assert!(told.already() && nowhere_else());

        // A link at its own name.
        symlink(theirs.join(own), tmp.join("agent-browser-chrome-2")).unwrap();
        assert!(Told::folder(&tmp, &tmp.join("agent-browser-chrome-2")).is_none());
        // A link put at its name once it is held.
        std::fs::create_dir(tmp.join("agent-browser-chrome-3")).unwrap();
        let told = Told::folder(&tmp, &tmp.join("agent-browser-chrome-3")).unwrap();
        std::fs::rename(tmp.join("agent-browser-chrome-3"), tmp.join("moved")).unwrap();
        symlink(theirs.join(own), tmp.join("agent-browser-chrome-3")).unwrap();
        told.say("3").unwrap();
        assert_eq!(written(tmp.join("moved")).as_deref(), Some("3"));
        // Links in the folder, at both names it writes: one is as good as
        // said, the other is replaced.
        let told = Told::folder(&tmp, &tmp.join(own)).unwrap();
        std::fs::remove_file(tmp.join(own).join("DevToolsActivePort")).unwrap();
        symlink(theirs.join(own).join("a"), tmp.join(own).join("DevToolsActivePort")).unwrap();
        symlink(theirs.join(own).join("b"), tmp.join(own).join("DevToolsActivePort.pill")).unwrap();
        assert!(told.already());
        told.say("4").unwrap();
        assert_eq!(written(tmp.join(own)).as_deref(), Some("4"));
        assert!(nowhere_else());

        // Not its own folder by name or place, or none at all.
        for not in [tmp.join("other"), tmp.join(own).join(own), theirs.join(own), tmp.join("agent-browser-chrome-9"), tmp.join(own).join(".."), PathBuf::from("/"), PathBuf::new(), tmp.clone()] {
            assert!(Told::folder(&tmp, &not).is_none(), "{}", not.display());
        }
        let _ = std::fs::remove_dir_all(dir);
    }
}
