//! A VM run by a helper program, one process per VM, spoken to in JSON
//! framed by four bytes of length on its standard input and output: the
//! protocol `pill-vm-darwin` (Virtualization.framework) and `pill-vm-krun`
//! (libkrun) both speak (`pill/docs/microvm.md`).

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::oneshot;

use super::driver::{GuestStream, Running};

/// What a helper said when asked whether this machine can run a VM.
#[derive(Debug)]
pub enum Probed {
    /// It answered: `{"available", "reason", "code"}`.
    Said(Value),
    /// It did not run, or did not answer in time, or said nothing readable.
    Silent(String),
}

/// Runs `<helper> probe` and reads its one line of JSON.
pub async fn probe(helper: &Path, clear_env: bool) -> Probed {
    let mut command = Command::new(helper);
    command.arg("probe").stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(super::driver::CREATE_NO_WINDOW);
    if clear_env {
        command.env_clear();
    }
    // Started under the spawn lock, waited on outside it.
    let probed = async { crate::process::with_spawn_lock(|| command.spawn())?.wait_with_output().await };
    match tokio::time::timeout(std::time::Duration::from_secs(10), probed).await {
        Err(_) => Probed::Silent("it did not answer".into()),
        Ok(Err(err)) => Probed::Silent(format!("it did not run: {err}")),
        Ok(Ok(out)) => match serde_json::from_slice::<Value>(&out.stdout) {
            Ok(said) => Probed::Said(said),
            Err(_) => Probed::Silent(format!("it said nothing readable ({}; {})", out.status, String::from_utf8_lossy(&out.stdout).trim())),
        },
    }
}

/// One helper process.
pub struct Helper {
    name: &'static str,
    stdin: tokio::sync::Mutex<ChildStdin>,
    waiting: Mutex<HashMap<u64, oneshot::Sender<Value>>>,
    next: AtomicU64,
    gone: Mutex<Option<String>>,
}

impl Helper {
    /// Starts `<program> serve`, its errors to `log`. With `clear_env` it
    /// runs with no variables at all: nothing of the node's environment
    /// reaches the VMM, nor through it the guest.
    pub fn spawn(program: &Path, name: &'static str, log: &Path, clear_env: bool) -> anyhow::Result<(Arc<Self>, Child)> {
        let stderr = std::fs::OpenOptions::new().create(true).append(true).open(log)?;
        let mut command = Command::new(program);
        command.arg("serve").stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(stderr).kill_on_drop(true);
        #[cfg(windows)]
        command.creation_flags(super::driver::CREATE_NO_WINDOW);
        if clear_env {
            command.env_clear();
        }
        let mut child = crate::process::with_spawn_lock(|| command.spawn())?;
        let stdin = child.stdin.take().expect("piped");
        let mut stdout = child.stdout.take().expect("piped");
        let helper = Arc::new(Self { name, stdin: tokio::sync::Mutex::new(stdin), waiting: Mutex::new(HashMap::new()), next: AtomicU64::new(1), gone: Mutex::new(None) });
        let reader = helper.clone();
        tokio::spawn(async move {
            loop {
                let mut len = [0u8; 4];
                if stdout.read_exact(&mut len).await.is_err() {
                    break;
                }
                let len = u32::from_be_bytes(len) as usize;
                if len > 1 << 20 {
                    break;
                }
                let mut body = vec![0u8; len];
                if stdout.read_exact(&mut body).await.is_err() {
                    break;
                }
                let Ok(said) = serde_json::from_slice::<Value>(&body) else { continue };
                if let Some(id) = said["id"].as_u64() {
                    if let Some(waiter) = reader.waiting.lock().unwrap_or_else(std::sync::PoisonError::into_inner).remove(&id) {
                        let _ = waiter.send(said);
                    }
                } else if said["event"] == "stopped" {
                    *reader.gone.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = Some(said["reason"].as_str().unwrap_or("the guest stopped").to_owned());
                }
            }
            let mut gone = reader.gone.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
            gone.get_or_insert_with(|| format!("{} ended", reader.name));
            // Whoever waits for an answer hears none.
            reader.waiting.lock().unwrap_or_else(std::sync::PoisonError::into_inner).clear();
        });
        Ok((helper, child))
    }

    pub async fn call(&self, method: &str, params: Value, within: std::time::Duration) -> anyhow::Result<Value> {
        let id = self.next.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = oneshot::channel();
        self.waiting.lock().unwrap_or_else(std::sync::PoisonError::into_inner).insert(id, tx);
        let body = serde_json::to_vec(&json!({ "id": id, "method": method, "params": params }))?;
        {
            let mut stdin = self.stdin.lock().await;
            stdin.write_all(&(body.len() as u32).to_be_bytes()).await?;
            stdin.write_all(&body).await?;
            stdin.flush().await?;
        }
        let said = tokio::time::timeout(within, rx)
            .await
            .map_err(|_| anyhow::anyhow!("{} did not answer {method} in time", self.name))?
            .map_err(|_| anyhow::anyhow!("{} ended before answering {method}", self.name))?;
        if let Some(error) = said["error"].as_str() {
            anyhow::bail!("{method}: {error}");
        }
        Ok(said["result"].clone())
    }

    pub fn gone(&self) -> Option<String> {
        self.gone.lock().unwrap_or_else(std::sync::PoisonError::into_inner).clone()
    }
}

/// Boots a VM through a helper: spawns it, asks it to `boot` with `params`
/// (answered within a minute), waits until its guest agent runs a command,
/// and keeps it. `can_save`: the helper can save this VM's state.
#[allow(clippy::too_many_arguments)]
pub async fn boot(program: &Path, name: &'static str, instance: &Path, socket: PathBuf, state: PathBuf, params: Value, clear_env: bool, can_save: bool) -> anyhow::Result<Box<dyn Running>> {
    let (helper, mut child) = Helper::spawn(program, name, &instance.join("helper.log"), clear_env)?;
    let answer = match helper.call("boot", params, std::time::Duration::from_secs(60)).await {
        Ok(answer) => answer,
        Err(err) => {
            let _ = child.kill().await;
            return Err(err);
        }
    };
    if let Err(err) = guest_answers(&socket, GUEST_START).await {
        let _ = helper.call("stop", json!({}), std::time::Duration::from_secs(5)).await;
        let _ = child.kill().await;
        return Err(err);
    }
    Ok(Box::new(HelperVm { helper, child: Mutex::new(Some(child)), socket, state, restored: answer["restored"] == true, can_save }))
}

/// How long a booted guest has to start its agent.
pub const GUEST_START: std::time::Duration = std::time::Duration::from_secs(30);

/// Waits until the guest agent answers through the exec socket: a
/// readiness probe (`PING`/`PONG`, nothing run in the guest), or `/bin/true`
/// to its exit for an agent from before the probe ([`driver::await_guest`]).
/// Both helpers listen there before the guest does, and pass a connection on
/// only once it is up; one made too early is closed (or never answered), and
/// tried again after a short, growing wait (2 ms up to 50 ms).
///
/// [`driver::await_guest`]: super::driver::await_guest
pub async fn guest_answers(socket: &Path, within: std::time::Duration) -> anyhow::Result<()> {
    super::driver::await_guest(
        || {
            let socket = socket.to_owned();
            async move { anyhow::Ok(connect_socket(&socket).await?) }
        },
        within,
    )
    .await
}

/// A stream to the guest agent through the socket a helper listens on.
async fn connect_socket(socket: &Path) -> std::io::Result<Box<dyn GuestStream>> {
    Ok(Box::new(super::af_unix::connect(socket).await?))
}

/// A VM a helper runs.
pub struct HelperVm {
    helper: Arc<Helper>,
    child: Mutex<Option<Child>>,
    socket: PathBuf,
    state: PathBuf,
    restored: bool,
    can_save: bool,
}

/// With a trailing slash the helper keeps a folder: the state and the
/// machine's identifier in it.
pub fn as_folder(path: &Path) -> String {
    let mut text = path.to_string_lossy().into_owned();
    if !text.ends_with('/') {
        text.push('/');
    }
    text
}

impl HelperVm {
    async fn reap(&self) {
        let child = self.child.lock().unwrap_or_else(std::sync::PoisonError::into_inner).take();
        if let Some(mut child) = child
            && tokio::time::timeout(std::time::Duration::from_secs(5), child.wait()).await.is_err()
        {
            let _ = child.kill().await;
        }
    }
}

#[async_trait::async_trait]
impl Running for HelperVm {
    fn restored(&self) -> bool {
        self.restored
    }

    fn can_save(&self) -> bool {
        self.can_save
    }

    async fn connect(&self) -> anyhow::Result<Box<dyn GuestStream>> {
        // The guest agent may still be starting just after a cold boot.
        let until = tokio::time::Instant::now() + std::time::Duration::from_secs(20);
        let mut backoff = super::driver::Backoff::new();
        loop {
            match connect_socket(&self.socket).await {
                Ok(stream) => return Ok(stream),
                Err(err) if tokio::time::Instant::now() >= until => anyhow::bail!("the VM's guest is not reachable: {err}"),
                Err(_) => backoff.wait().await,
            }
        }
    }

    async fn balloon(&self, target_mb: u32) -> anyhow::Result<()> {
        self.helper.call("balloon", json!({ "target_mb": target_mb }), std::time::Duration::from_secs(10)).await.map(|_| ())
    }

    async fn save(self: Box<Self>) -> anyhow::Result<()> {
        let saved = self.helper.call("save", json!({ "path": as_folder(&self.state) }), std::time::Duration::from_secs(120)).await;
        if saved.is_err() {
            // A failed save leaves the VM paused: it is stopped instead. The
            // manager had the guest write its disks out just before.
            let _ = self.helper.call("stop", json!({}), std::time::Duration::from_secs(10)).await;
        }
        self.reap().await;
        saved.map(|_| ())
    }

    async fn stop(self: Box<Self>) -> anyhow::Result<()> {
        let stopped = self.helper.call("stop", json!({}), std::time::Duration::from_secs(10)).await;
        self.reap().await;
        stopped.map(|_| ())
    }

    fn gone(&self) -> Option<String> {
        self.helper.gone()
    }
}

// The guest agent (`pill_vm_guest`) and its Unix sockets are Unix's.
#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_guest_is_up_only_once_a_command_runs_to_its_exit() {
        let dir = std::env::temp_dir().join(format!("pill-helper-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let socket = dir.join("exec.sock");
        // Nothing there: not up, and said so once the time is out.
        let err = guest_answers(&socket, std::time::Duration::from_millis(300)).await.unwrap_err();
        assert!(err.to_string().contains("did not answer"), "{err}");
        // A helper while the guest boots: connections taken and held 150 ms,
        // then closed with nothing said. Never "up".
        let listener = tokio::net::UnixListener::bind(&socket).unwrap();
        let holding = tokio::spawn(async move {
            loop {
                let (held, _) = listener.accept().await.unwrap();
                tokio::time::sleep(std::time::Duration::from_millis(150)).await;
                drop(held);
            }
        });
        let err = guest_answers(&socket, std::time::Duration::from_millis(800)).await.unwrap_err();
        assert!(err.to_string().contains("did not answer"), "{err}");
        holding.abort();
        let _ = std::fs::remove_file(&socket);
        // Then the agent: up.
        let listener = tokio::net::UnixListener::bind(&socket).unwrap();
        let agent = tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            pill_vm_guest::serve(stream, pill_vm_guest::Runner::default()).await.unwrap();
        });
        guest_answers(&socket, std::time::Duration::from_secs(5)).await.unwrap();
        agent.await.unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn an_agent_that_is_up_answers_its_probe_in_one_round_trip_and_an_older_one_runs_bin_true() {
        use pill_proto::vm::exec;
        let dir = std::env::temp_dir().join(format!("pill-helper-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let socket = dir.join("exec.sock");
        // The current agent: one connection, answered PONG.
        let listener = tokio::net::UnixListener::bind(&socket).unwrap();
        let agent = tokio::spawn(async move {
            let mut accepted = 0;
            while let Ok(Ok((stream, _))) = tokio::time::timeout(std::time::Duration::from_millis(300), listener.accept()).await {
                accepted += 1;
                tokio::spawn(pill_vm_guest::serve(stream, pill_vm_guest::Runner::default()));
            }
            accepted
        });
        let started = std::time::Instant::now();
        guest_answers(&socket, std::time::Duration::from_secs(5)).await.unwrap();
        assert!(started.elapsed() < std::time::Duration::from_secs(1), "{:?}", started.elapsed());
        assert_eq!(agent.await.unwrap(), 1);
        let _ = std::fs::remove_file(&socket);
        // An agent from before the probe: it says ERROR to PING, then runs
        // /bin/true on the next connection.
        let listener = tokio::net::UnixListener::bind(&socket).unwrap();
        let old = tokio::spawn(async move {
            let mut said = Vec::new();
            while let Ok(Ok((mut stream, _))) = tokio::time::timeout(std::time::Duration::from_millis(300), listener.accept()).await {
                match pill_vm_guest::read_frame(&mut stream).await.unwrap() {
                    Some((exec::REQUEST, body)) => {
                        let request: exec::Request = serde_json::from_slice(&body).unwrap();
                        said.push(request.argv.join(" "));
                        while let Some((kind, _)) = pill_vm_guest::read_frame(&mut stream).await.unwrap() {
                            if kind == exec::STDIN_END {
                                break;
                            }
                        }
                        pill_vm_guest::write_frame(&mut stream, exec::EXIT, br#"{"code":0}"#).await.unwrap();
                    }
                    Some((kind, _)) => {
                        said.push(format!("kind {kind}"));
                        pill_vm_guest::write_frame(&mut stream, exec::ERROR, b"a frame came before the request").await.unwrap();
                    }
                    None => {}
                }
            }
            said
        });
        guest_answers(&socket, std::time::Duration::from_secs(5)).await.unwrap();
        assert_eq!(old.await.unwrap(), [format!("kind {}", exec::PING), "/bin/true".to_owned()]);
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(all(test, windows))]
mod windows_tests {
    use super::*;

    /// A guest is reached through a helper's socket here too: a probe on
    /// it answered is a guest that is up, a silent close is not.
    #[tokio::test]
    async fn a_guest_behind_a_helpers_socket_is_up_once_it_answers() {
        use pill_proto::vm::exec;
        let dir = std::env::temp_dir().join(format!("phw-{}", &uuid::Uuid::new_v4().simple().to_string()[..10]));
        std::fs::create_dir_all(&dir).unwrap();
        let socket = dir.join("guest.sock");
        let err = guest_answers(&socket, std::time::Duration::from_millis(300)).await.unwrap_err();
        assert!(err.to_string().contains("did not answer"), "{err}");
        let listener = super::super::af_unix::bind(&socket).unwrap();
        let agent = tokio::spawn(async move {
            // The helper's early accept: a whole try (the probe, then the
            // command asked for in its place) closed with nothing said.
            for _ in 0..2 {
                drop(listener.accept().await.unwrap());
            }
            let (mut stream, _) = listener.accept().await.unwrap();
            let (kind, _) = pill_vm_wire::read_frame(&mut stream).await.unwrap().unwrap();
            pill_vm_wire::write_frame(&mut stream, exec::PONG, &[]).await.unwrap();
            kind
        });
        guest_answers(&socket, std::time::Duration::from_secs(10)).await.unwrap();
        assert_eq!(agent.await.unwrap(), exec::PING);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A helper dropped (a boot given up on) is ended, not left running with
    /// its input still open.
    #[tokio::test]
    async fn a_helper_let_go_of_is_ended() {
        let dir = std::env::temp_dir().join(format!("phw-{}", &uuid::Uuid::new_v4().simple().to_string()[..10]));
        std::fs::create_dir_all(&dir).unwrap();
        // A program that reads its input until that closes.
        let program = PathBuf::from(std::env::var_os("SystemRoot").unwrap()).join("System32").join("cmd.exe");
        let (_helper, child) = Helper::spawn(&program, "cmd", &dir.join("helper.log"), false).unwrap();
        let pid = child.id().unwrap() as i32;
        assert!(crate::process::alive(pid));
        drop(child);
        for _ in 0..200 {
            if !crate::process::alive(pid) {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        assert!(!crate::process::alive(pid), "it outlived its driver");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
