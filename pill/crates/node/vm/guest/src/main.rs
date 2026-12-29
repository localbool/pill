//! `pill-vm-guest`: the agent inside a node's Isolated VM. Listens on vsock
//! port 7421 (or `--unix <path>`) and runs each request it is sent.
//!
//! Started as the VM's PID 1 (by the image's `init`), it forks first: PID 1
//! stays behind and only reaps, so a process whose parent ended (a
//! command's child left behind) never lingers as a zombie, and the agent
//! runs as its child. If the agent ends, the VM powers off: the node boots
//! it again on the next command.
//!
//! Unix only, like the library it runs: built anywhere else (Windows), it
//! says so and exits 2.

#[cfg(unix)]
use pill_vm_guest::Runner;

#[cfg(not(unix))]
fn main() {
    eprintln!("pill-vm-guest runs inside an Isolated VM's Linux guest (or on Unix with --unix), not on this system");
    std::process::exit(2);
}

#[cfg(unix)]
fn main() -> anyhow::Result<()> {
    #[cfg(target_os = "linux")]
    if std::process::id() == 1 {
        init_and_reap();
    }
    let args: Vec<String> = std::env::args().skip(1).collect();
    let runner = Runner {
        base_env: vec![
            ("PATH".into(), "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin".into()),
            ("HOME".into(), pill_vm_guest::HOME.into()),
            ("USER".into(), "pill".into()),
            ("LANG".into(), "C.UTF-8".into()),
        ],
        clear_env: true,
        as_owner: true,
        ..Runner::default()
    };
    let rt = tokio::runtime::Builder::new_multi_thread().enable_all().build()?;
    rt.block_on(async move {
        match args.first().map(String::as_str) {
            #[cfg(unix)]
            Some("--unix") => {
                let path = args.get(1).ok_or_else(|| anyhow::anyhow!("--unix takes a path"))?;
                pill_vm_guest::listen_unix(std::path::Path::new(path), runner).await
            }
            #[cfg(target_os = "linux")]
            None | Some("--vsock") => {
                let port = args.get(1).and_then(|p| p.parse().ok()).unwrap_or(pill_proto::vm::exec::GUEST_PORT);
                let (owner, settling) = settle_owner();
                pill_vm_guest::listen_vsock(port, Runner { default_owner: Some(owner), home_disk: Some("/".into()), settling, ..runner }).await
            }
            _ => anyhow::bail!("pill-vm-guest takes --vsock [port] (Linux) or --unix <path>"),
        }
    })
}

/// Who every command in this VM runs as: the machine's user, who owns the
/// folders it shares. Starts to make `/home/pill` theirs, which every command
/// waits for; a full one takes longer than the node waits for the agent to
/// answer, so the agent listens meanwhile. What fails is said on the console,
/// and commands run all the same.
#[cfg(target_os = "linux")]
fn settle_owner() -> ((u32, u32), pill_vm_guest::Settling) {
    use pill_vm_guest::{HOME, HOME_OWNER_MARKER, PILL_UID};
    use std::path::Path;
    let cmdline = std::fs::read_to_string("/proc/cmdline").unwrap_or_default();
    let (uid, gid) = pill_vm_guest::share_owner_from_cmdline(&cmdline).unwrap_or((PILL_UID, PILL_UID));
    let settling = pill_vm_guest::Settling::start(move || {
        let (passwd, group, disk) = (Path::new("/etc/passwd"), Path::new("/etc/group"), Path::new("/"));
        if let Err(err) = pill_vm_guest::prepare_vm_home(uid, gid, passwd, group, Path::new(HOME), Some(disk), Some(Path::new(HOME_OWNER_MARKER))) {
            eprintln!("pill-vm-guest: the home of the user {uid}: {err}");
        }
    });
    ((uid, gid), settling)
}

/// As PID 1: forks the agent, then reaps every child the system hands it,
/// for as long as the VM runs. Returns only in the agent.
#[cfg(target_os = "linux")]
fn init_and_reap() {
    // SAFETY: fork before any thread exists (no runtime yet); the child
    // returns to run the agent, the parent only calls waitpid and reboot.
    let agent = unsafe { libc::fork() };
    if agent < 0 {
        // No second process: the agent runs as PID 1, without a reaper.
        eprintln!("pill-vm-guest: fork: {}", std::io::Error::last_os_error());
        return;
    }
    if agent == 0 {
        return;
    }
    loop {
        let mut status = 0;
        // SAFETY: waitpid on any child, blocking; nothing else runs here.
        let pid = unsafe { libc::waitpid(-1, &mut status, 0) };
        if pid == agent {
            eprintln!("pill-vm-guest: the agent ended ({status}): the VM powers off");
            // SAFETY: the VM's own power-off; nothing in it is kept.
            unsafe {
                libc::sync();
                libc::reboot(libc::RB_POWER_OFF);
            }
            std::process::exit(1);
        }
        if pid < 0 {
            std::thread::sleep(std::time::Duration::from_millis(200));
        }
    }
}
