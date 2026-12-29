//! A Unix PTY's master side, read and written by threads that are never
//! stuck in it.
//!
//! A blocking read or write on a PTY's master can't be called off: a write
//! into a program that reads no input, or a read while something that
//! outlived the shell still holds the terminal, stays in the kernel, and the
//! thread, its descriptor and the PTY with it, until the process ends. Here
//! the master is non-blocking and each end waits in `poll`, on the PTY and
//! on a pipe that says the terminal was let go of ([`Cancel`]), so a close
//! ends both threads at once, and the last descriptor of the master with
//! them (which hangs up whatever still holds the terminal).

use std::fs::File;
use std::io::{self, PipeReader, PipeWriter, Read, Write};
use std::os::fd::{AsRawFd, BorrowedFd};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

/// How long a wait for room to write lasts before it is tried again all the
/// same. Linux wakes a PTY's writer as its reader starts to take input, which
/// can be a moment before there is room: a wake missed so costs this much, and
/// never the terminal.
const RELOOK: Duration = Duration::from_millis(250);

/// How long to wait where `poll` calls an end ready that then is not (or
/// can't watch it at all): never a busy loop.
const NOT_READY_AFTER_ALL: Duration = Duration::from_millis(10);

/// Calls off whatever waits on it, now and from then on.
pub(super) struct Cancel {
    /// Taken as it is called off: a byte that nobody reads, so every wait on
    /// `heard` ends, however many there are and whenever they start.
    tell: Mutex<Option<PipeWriter>>,
    heard: PipeReader,
}

impl Cancel {
    pub fn new() -> io::Result<Arc<Self>> {
        let (heard, tell) = io::pipe()?;
        Ok(Arc::new(Self {
            tell: Mutex::new(Some(tell)),
            heard,
        }))
    }

    pub fn cancel(&self) {
        let tell = self
            .tell
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take();
        if let Some(mut tell) = tell {
            let _ = tell.write_all(&[1]);
        }
    }

    fn is_cancelled(&self) -> bool {
        self.tell
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .is_none()
    }
}

/// One end of a PTY's master, its own descriptor: reads and writes block as
/// a caller of `Read` and `Write` expects, until [`Cancel::cancel`]
/// (`BrokenPipe` from then on).
pub(super) struct PtyEnd {
    file: File,
    cancel: Arc<Cancel>,
}

impl PtyEnd {
    /// An end of `master`. Every descriptor of that master turns
    /// non-blocking with it: they share one file description.
    pub fn new(master: BorrowedFd<'_>, cancel: Arc<Cancel>) -> io::Result<Self> {
        let own = master.try_clone_to_owned()?;
        // SAFETY: `own` is an open descriptor for both calls.
        let set = unsafe {
            let flags = libc::fcntl(own.as_raw_fd(), libc::F_GETFL);
            flags != -1 && libc::fcntl(own.as_raw_fd(), libc::F_SETFL, flags | libc::O_NONBLOCK) != -1
        };
        if !set {
            return Err(io::Error::last_os_error());
        }
        Ok(Self {
            file: File::from(own),
            cancel,
        })
    }

    /// An end of a `portable-pty` master.
    pub fn of(master: &dyn portable_pty::MasterPty, cancel: Arc<Cancel>) -> io::Result<Self> {
        let fd = master
            .as_raw_fd()
            .ok_or_else(|| io::Error::other("the PTY has no descriptor"))?;
        // SAFETY: `master` owns it, and is borrowed for as long as this is.
        Self::new(unsafe { BorrowedFd::borrow_raw(fd) }, cancel)
    }

    fn cancelled() -> io::Error {
        io::Error::new(io::ErrorKind::BrokenPipe, "terminal input closed")
    }

    /// Waits for `events`, `most` at most (for ever with none), or until
    /// called off. `was_ready`: the last wait said so and it was not, so this
    /// one only lets a moment pass. Whether the PTY is said to be ready.
    fn wait(&self, events: libc::c_short, most: Option<Duration>, was_ready: bool) -> io::Result<bool> {
        let look = |fd: libc::c_int, events| libc::pollfd {
            fd,
            events,
            revents: 0,
        };
        // A negative descriptor is passed over.
        let pty = if was_ready { -1 } else { self.file.as_raw_fd() };
        let most = if was_ready { Some(NOT_READY_AFTER_ALL) } else { most };
        let most = most.map_or(-1, |most| most.as_millis() as libc::c_int);
        let mut looks = [
            look(pty, events),
            look(self.cancel.heard.as_raw_fd(), libc::POLLIN),
        ];
        // SAFETY: `looks` is two `pollfd`s, both descriptors open for the call.
        let ready = unsafe { libc::poll(looks.as_mut_ptr(), looks.len() as libc::nfds_t, most) };
        if ready < 0 {
            let error = io::Error::last_os_error();
            return if error.kind() == io::ErrorKind::Interrupted {
                Ok(false)
            } else {
                Err(error)
            };
        }
        if looks[1].revents != 0 {
            return Err(Self::cancelled());
        }
        Ok(looks[0].revents != 0)
    }

    /// `io` tried until it does something, waiting for `events` in between.
    fn when_ready(
        &mut self,
        events: libc::c_short,
        most: Option<Duration>,
        mut io: impl FnMut(&mut File) -> io::Result<usize>,
    ) -> io::Result<usize> {
        let mut was_ready = false;
        loop {
            if self.cancel.is_cancelled() {
                return Err(Self::cancelled());
            }
            match io(&mut self.file) {
                Err(error) if error.kind() == io::ErrorKind::WouldBlock => {}
                Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                done => return done,
            }
            was_ready = self.wait(events, most, was_ready)?;
        }
    }
}

impl Read for PtyEnd {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        match self.when_ready(libc::POLLIN, None, |file| file.read(buf)) {
            // Linux's word for a terminal nothing holds any longer: its end.
            Err(error) if error.raw_os_error() == Some(libc::EIO) => Ok(0),
            read => read,
        }
    }
}

impl Write for PtyEnd {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.when_ready(libc::POLLOUT, Some(RELOOK), |file| file.write(buf))
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// Waits for process `pid`, a child not waited for yet, to end, and leaves
/// it to be waited for: the signal that ended it, by name, if one did.
/// (`portable-pty` keeps the signal to itself.)
///
/// Darwin's `waitid` also answers for a child that is only stopped, though
/// `WEXITED` alone was asked for, and every time it is asked: that one is
/// looked at again after a while.
pub(super) fn ended_by(pid: u32) -> Option<String> {
    loop {
        // SAFETY: `siginfo_t` is plain data the call fills in.
        let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
        // SAFETY: `info` outlives the call.
        let waited = unsafe { libc::waitid(libc::P_PID, pid as libc::id_t, &mut info, libc::WEXITED | libc::WNOWAIT) };
        if waited == 0 {
            match info.si_code {
                libc::CLD_EXITED => return None,
                // SAFETY: a child's end is what `waitid` filled `info` in with.
                libc::CLD_KILLED | libc::CLD_DUMPED => return Some(signal_name(unsafe { info.si_status() })),
                _ => std::thread::sleep(RELOOK),
            }
        } else if io::Error::last_os_error().kind() != io::ErrorKind::Interrupted {
            return None;
        }
    }
}

/// A signal's name (`SIGKILL`), or its number where it has none here.
fn signal_name(signal: libc::c_int) -> String {
    let name = match signal {
        libc::SIGHUP => "SIGHUP",
        libc::SIGINT => "SIGINT",
        libc::SIGQUIT => "SIGQUIT",
        libc::SIGILL => "SIGILL",
        libc::SIGTRAP => "SIGTRAP",
        libc::SIGABRT => "SIGABRT",
        libc::SIGBUS => "SIGBUS",
        libc::SIGFPE => "SIGFPE",
        libc::SIGKILL => "SIGKILL",
        libc::SIGUSR1 => "SIGUSR1",
        libc::SIGSEGV => "SIGSEGV",
        libc::SIGUSR2 => "SIGUSR2",
        libc::SIGPIPE => "SIGPIPE",
        libc::SIGALRM => "SIGALRM",
        libc::SIGTERM => "SIGTERM",
        libc::SIGXCPU => "SIGXCPU",
        libc::SIGXFSZ => "SIGXFSZ",
        libc::SIGSYS => "SIGSYS",
        other => return other.to_string(),
    };
    name.to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::fd::{AsFd, FromRawFd, OwnedFd};
    use std::sync::mpsc;

    /// What is called off ends well within this.
    const AT_ONCE: Duration = Duration::from_secs(2);

    /// A PTY of the test's own, its slave raw: `(master, slave)`.
    fn pty() -> (OwnedFd, File) {
        let (mut master, mut slave) = (-1, -1);
        // SAFETY: both are written by the call; the rest may be null.
        let opened = unsafe { libc::openpty(&mut master, &mut slave, std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut()) };
        assert_eq!(opened, 0, "{}", io::Error::last_os_error());
        // SAFETY: `slave` is open, and `mode` filled in before it is read.
        unsafe {
            let mut mode: libc::termios = std::mem::zeroed();
            assert_eq!(libc::tcgetattr(slave, &mut mode), 0);
            libc::cfmakeraw(&mut mode);
            assert_eq!(libc::tcsetattr(slave, libc::TCSANOW, &mode), 0);
        }
        // SAFETY: both are open, and nobody else's.
        unsafe { (OwnedFd::from_raw_fd(master), File::from_raw_fd(slave)) }
    }

    #[test]
    fn a_wedged_write_and_an_idle_read_end_as_they_are_called_off() {
        let (master, _slave) = pty();
        let cancel = Cancel::new().unwrap();
        let (ended, ends) = mpsc::channel();
        let mut writer = PtyEnd::new(master.as_fd(), cancel.clone()).unwrap();
        let mut reader = PtyEnd::new(master.as_fd(), cancel.clone()).unwrap();
        let said = ended.clone();
        std::thread::spawn(move || {
            // Far more than a PTY holds, and nobody reads it.
            let _ = said.send(("write", writer.write_all(&vec![b'x'; 4 * 1024 * 1024]).unwrap_err().kind()));
        });
        std::thread::spawn(move || {
            let _ = ended.send(("read", reader.read(&mut [0; 16]).unwrap_err().kind()));
        });
        assert!(ends.recv_timeout(Duration::from_millis(700)).is_err(), "neither was waiting");
        cancel.cancel();
        let mut both = [ends.recv_timeout(AT_ONCE).expect("one still waits"), ends.recv_timeout(AT_ONCE).expect("the other still waits")];
        both.sort_unstable_by_key(|(what, _)| *what);
        assert_eq!(both, [("read", io::ErrorKind::BrokenPipe), ("write", io::ErrorKind::BrokenPipe)]);
        // From then on too.
        let mut late = PtyEnd::new(master.as_fd(), cancel).unwrap();
        assert_eq!(late.write(b"x").unwrap_err().kind(), io::ErrorKind::BrokenPipe);
    }

    #[test]
    fn a_write_waits_for_a_slow_reader_and_loses_nothing() {
        const BYTES: usize = 512 * 1024;
        let (master, mut slave) = pty();
        let cancel = Cancel::new().unwrap();
        let mut writer = PtyEnd::new(master.as_fd(), cancel).unwrap();
        let sent: Vec<u8> = (0..BYTES).map(|n| (n % 251) as u8).collect();
        let expected = sent.clone();
        let (ended, end) = mpsc::channel();
        std::thread::spawn(move || {
            let mut got = Vec::new();
            let mut piece = [0; 8 * 1024];
            while got.len() < BYTES {
                let read = slave.read(&mut piece).unwrap();
                got.extend_from_slice(&piece[..read]);
                if got.len() % (64 * 1024) < read {
                    std::thread::sleep(Duration::from_millis(20));
                }
            }
            let _ = ended.send(got);
        });
        writer.write_all(&sent).unwrap();
        let got = end.recv_timeout(Duration::from_secs(60)).expect("what was written never all came");
        assert!(got == expected, "what came is not what was written");
    }

    #[test]
    fn a_read_ends_with_what_was_said_before_the_terminal_was_let_go_of() {
        let (master, mut slave) = pty();
        let mut reader = PtyEnd::new(master.as_fd(), Cancel::new().unwrap()).unwrap();
        let last_words = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(100));
            slave.write_all(b"last words").unwrap();
        });
        let mut said = Vec::new();
        reader.read_to_end(&mut said).unwrap();
        last_words.join().unwrap();
        assert_eq!(said, b"last words");
    }

    #[test]
    fn what_ended_a_process_is_named_and_the_process_left_to_wait_for() {
        for (script, signal) in [("kill -9 $$", Some("SIGKILL")), ("kill -TERM $$", Some("SIGTERM")), ("exit 3", None)] {
            let mut child = std::process::Command::new("/bin/sh").args(["-c", script]).spawn().unwrap();
            assert_eq!(ended_by(child.id()).as_deref(), signal, "{script}");
            let status = child.wait().unwrap();
            assert_eq!(status.code(), signal.is_none().then_some(3), "{script}");
        }
        assert_eq!(signal_name(200), "200");
    }

    #[test]
    fn a_process_that_is_only_stopped_has_not_ended() {
        let mut child = std::process::Command::new("/bin/sh").args(["-c", "kill -STOP $$; exit 3"]).spawn().unwrap();
        let pid = child.id();
        let (ended, end) = mpsc::channel();
        std::thread::spawn(move || {
            let _ = ended.send(ended_by(pid));
        });
        assert!(end.recv_timeout(Duration::from_millis(700)).is_err(), "it has not ended");
        // SAFETY: a child of this test's, not waited for yet.
        assert_eq!(unsafe { libc::kill(pid as libc::pid_t, libc::SIGKILL) }, 0);
        assert_eq!(end.recv_timeout(AT_ONCE).expect("its end is noticed").as_deref(), Some("SIGKILL"));
        child.wait().unwrap();
    }
}
