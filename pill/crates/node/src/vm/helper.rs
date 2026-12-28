//! A VM run by a helper program, one process per VM, spoken to in JSON
//! framed by four bytes of length on its standard input and output: the
//! protocol `pill-vm-darwin` (Virtualization.framework) and `pill-vm-krun`
//! (libkrun) both speak (`pill/docs/microvm.md`).

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::oneshot;

use super::driver::{GuestStream, Running};
use super::leftovers::{AFTER_BOOT, CLEAN_WITHIN, Leftovers, SETTLE};

/// What a helper said when asked whether this machine can run a VM.
#[derive(Debug)]
pub enum Probed {
    /// It answered: `{"available", "reason", "code"}`.
    Said(Value),
    /// It did not run, or did not answer in time, or said nothing readable.
    Silent(String),
}

/// How long a helper has to answer whether this machine can run a VM.
const ANSWERS_WITHIN: std::time::Duration = std::time::Duration::from_secs(10);

/// How many looks in a row may go unanswered in that time before a machine that
/// could run a VM is said to run none.
const UNANSWERED: u32 = 2;

/// Asks a driver's helper whether this machine can run a VM. No answer in time
/// says nothing of that: a machine busy booting another VM is slow to start any
/// program. So what the helper said last stands for a while. Whatever it says,
/// and that it does not run at all, counts at once.
#[derive(Default)]
pub struct Asker {
    /// How many more looks may go unanswered: none until it has said yes.
    spare: AtomicU32,
}

impl Asker {
    pub async fn probe(&self, helper: &Path, clear_env: bool) -> Probed {
        let Some(probed) = ask(helper, clear_env).await else {
            let spare = self.spare.fetch_update(Ordering::SeqCst, Ordering::SeqCst, |spare| spare.checked_sub(1));
            if spare.is_err() {
                return Probed::Silent("it did not answer".into());
            }
            tracing::warn!(helper = %helper.display(), "whether this machine can run a VM was not answered in time: it could when last asked, and is taken to");
            return Probed::Said(json!({ "available": true, "reason": null, "code": null }));
        };
        let can = matches!(&probed, Probed::Said(said) if said["available"] == true);
        self.spare.store(if can { UNANSWERED } else { 0 }, Ordering::SeqCst);
        probed
    }
}

/// Runs `<helper> probe` and reads its one line of JSON. None: it did not
/// answer in time.
async fn ask(helper: &Path, clear_env: bool) -> Option<Probed> {
    let mut command = Command::new(helper);
    command.arg("probe").stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(super::driver::CREATE_NO_WINDOW);
    if clear_env {
        command.env_clear();
    }
    // Started under the spawn lock, waited on outside it.
    let probed = async { crate::process::with_spawn_lock(|| command.spawn())?.wait_with_output().await };
    Some(match tokio::time::timeout(ANSWERS_WITHIN, probed).await.ok()? {
        Err(err) => Probed::Silent(format!("it did not run: {err}")),
        Ok(out) => match serde_json::from_slice::<Value>(&out.stdout) {
            Ok(said) => Probed::Said(said),
            Err(_) => Probed::Silent(format!("it said nothing readable ({}; {})", out.status, String::from_utf8_lossy(&out.stdout).trim())),
        },
    })
}

/// One helper process.
pub struct Helper {
    name: &'static str,
    /// None once it is hung up on.
    stdin: tokio::sync::Mutex<Option<ChildStdin>>,
    waiting: Mutex<HashMap<u64, oneshot::Sender<Value>>>,
    next: AtomicU64,
    gone: Mutex<Option<String>>,
    /// Whether it cleans up after its VM and is believed when it says so: one
    /// that is not the VMM itself (Windows' `pill-vm-krun`, whose VMM is a
    /// confined process of its own, no event of which it passes on). Any
    /// other is ended on time whatever it says.
    cleans_up: bool,
    /// It said its VM is over and it is only taking back what it gave the VM
    /// (Windows: the ACEs on its folders).
    cleaning: AtomicBool,
    /// It took all of it back, by its own word. One that ended without
    /// saying so may have left something.
    cleaned: AtomicBool,
    /// Told each time it says that what was asked of it goes on
    /// (`{"event":"progress"}`): believed, as `cleaning` is, only of one that
    /// is not the VMM itself.
    progress: tokio::sync::watch::Sender<()>,
    /// Reads what it says, to its end.
    reader: Mutex<Option<tokio::task::JoinHandle<()>>>,
}

impl Helper {
    /// Starts `<program> serve`, its errors to `log`. With `clear_env` it
    /// runs with no variables at all: nothing of the node's environment
    /// reaches the VMM, nor through it the guest.
    /// `cleans_up`: see the field.
    pub fn spawn(program: &Path, name: &'static str, log: &Path, clear_env: bool, cleans_up: bool) -> anyhow::Result<(Arc<Self>, Child)> {
        let stderr = std::fs::OpenOptions::new().create(true).append(true).open(log)?;
        let mut command = Command::new(program);
        command.arg("serve").stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(stderr).kill_on_drop(true);
        #[cfg(windows)]
        command.creation_flags(super::driver::CREATE_NO_WINDOW);
        if clear_env {
            command.env_clear();
        }
        Self::start(name, command, cleans_up)
    }

    fn start(name: &'static str, mut command: Command, cleans_up: bool) -> anyhow::Result<(Arc<Self>, Child)> {
        let mut child = crate::process::with_spawn_lock(|| command.spawn())?;
        let stdin = child.stdin.take().expect("piped");
        let mut stdout = child.stdout.take().expect("piped");
        let helper = Arc::new(Self { name, stdin: tokio::sync::Mutex::new(Some(stdin)), waiting: Mutex::new(HashMap::new()), next: AtomicU64::new(1), gone: Mutex::new(None), cleans_up, cleaning: AtomicBool::new(false), cleaned: AtomicBool::new(false), progress: tokio::sync::watch::channel(()).0, reader: Mutex::new(None) });
        let reader = helper.clone();
        let reading = tokio::spawn(async move {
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
                } else if cleans_up && said["event"] == "cleaning" {
                    reader.cleaning.store(true, Ordering::SeqCst);
                    // Its VM is over, asked to or not.
                    reader.gone.lock().unwrap_or_else(std::sync::PoisonError::into_inner).get_or_insert_with(|| "the guest stopped".into());
                } else if cleans_up && said["event"] == "cleaned" {
                    reader.cleaned.store(said["left"].as_u64() == Some(0), Ordering::SeqCst);
                } else if cleans_up && said["event"] == "progress" {
                    reader.progress.send_replace(());
                }
            }
            let mut gone = reader.gone.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
            gone.get_or_insert_with(|| format!("{} ended", reader.name));
            // Whoever waits for an answer hears none.
            reader.waiting.lock().unwrap_or_else(std::sync::PoisonError::into_inner).clear();
        });
        *helper.reader.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = Some(reading);
        Ok((helper, child))
    }

    pub async fn call(&self, method: &str, params: Value, within: std::time::Duration) -> anyhow::Result<Value> {
        self.call_while_it_goes_on(method, params, within, within).await
    }

    /// [`call`](Helper::call), answered within `stall` of the last time the
    /// helper said that it goes on, and within `most` in all.
    async fn call_while_it_goes_on(&self, method: &str, params: Value, stall: std::time::Duration, most: std::time::Duration) -> anyhow::Result<Value> {
        let mut progress = self.progress.subscribe();
        let id = self.next.fetch_add(1, Ordering::SeqCst);
        let (tx, mut rx) = oneshot::channel();
        self.waiting.lock().unwrap_or_else(std::sync::PoisonError::into_inner).insert(id, tx);
        let body = serde_json::to_vec(&json!({ "id": id, "method": method, "params": params }))?;
        {
            let mut stdin = self.stdin.lock().await;
            let stdin = stdin.as_mut().ok_or_else(|| anyhow::anyhow!("{} is being ended", self.name))?;
            stdin.write_all(&(body.len() as u32).to_be_bytes()).await?;
            stdin.write_all(&body).await?;
            stdin.flush().await?;
        }
        let asked = tokio::time::Instant::now();
        let mut until = asked + stall.min(most);
        let said = loop {
            tokio::select! {
                biased;
                said = &mut rx => break said.map_err(|_| anyhow::anyhow!("{} ended before answering {method}", self.name))?,
                () = tokio::time::sleep_until(until) => {
                    if until < asked + most || stall >= most {
                        anyhow::bail!("{} did not answer {method} in time", self.name);
                    }
                    anyhow::bail!("{} still went on with {method} after {} s, and is given no longer", self.name, most.as_secs());
                }
                // The sender is `self`'s: it is never gone while this waits.
                _ = progress.changed() => until = (tokio::time::Instant::now() + stall).min(asked + most),
            }
        };
        if let Some(error) = said["error"].as_str() {
            anyhow::bail!("{method}: {error}");
        }
        Ok(said["result"].clone())
    }

    pub fn gone(&self) -> Option<String> {
        self.gone.lock().unwrap_or_else(std::sync::PoisonError::into_inner).clone()
    }

    /// Closes its input, which tells it to stop its VM. One being written to
    /// is not waited for.
    fn hang_up(&self) {
        if let Ok(mut stdin) = self.stdin.try_lock() {
            *stdin = None;
        }
    }

    /// Whether the helper, which has ended, may have left something: all it
    /// said is read first.
    async fn left_something(&self) -> bool {
        let reading = self.reader.lock().unwrap_or_else(std::sync::PoisonError::into_inner).take();
        if let Some(reading) = reading {
            let _ = tokio::time::timeout(std::time::Duration::from_secs(1), reading).await;
        }
        self.cleans_up && !self.cleaned.load(Ordering::SeqCst)
    }
}

/// How long a helper has to end once its VM was stopped, before it is asked
/// what keeps it.
const EXIT_WITHIN: std::time::Duration = std::time::Duration::from_secs(5);

/// Sees a helper whose VM was stopped to its end. One that does not end
/// `within` is killed, unless it said its VM is over and it is cleaning up:
/// that goes on without the caller, who has the VM stopped either way, until
/// it is done, another VM boots or it has taken [`CLEAN_WITHIN`]. A helper
/// killed is said so, and a sweep is owed.
///
/// In a task of its own: a caller let go of part way ends nothing early.
async fn end(helper: Arc<Helper>, mut child: Child, leftovers: Arc<Leftovers>, within: std::time::Duration) {
    let ending = tokio::spawn(async move {
        let name = helper.name;
        let started = std::time::Instant::now();
        if tokio::time::timeout(within, child.wait()).await.is_ok() {
            if helper.left_something().await {
                leftovers.owe(SETTLE);
            }
            return;
        }
        if !helper.cleaning.load(Ordering::SeqCst) {
            tracing::warn!(after_ms = started.elapsed().as_millis() as u64, "{name} did not end once its VM was stopped: it is killed, and what it left is swept");
            crate::tasks::kill_within(&mut child, crate::tasks::REAP).await;
            leftovers.owe(SETTLE);
            return;
        }
        tracing::info!("{name}'s VM is stopped; it is still taking back the access the VM had to its folders");
        tokio::spawn(async move {
            let (why, after) = tokio::select! {
                ended = tokio::time::timeout(CLEAN_WITHIN, child.wait()) => match ended {
                    Ok(_) => {
                        let took_ms = started.elapsed().as_millis() as u64;
                        if helper.left_something().await {
                            tracing::warn!(took_ms, "{name} did not take back all the access its VM had to its folders: what it left is swept");
                            leftovers.owe(SETTLE);
                        } else {
                            tracing::info!(took_ms, "{name} took back the access its VM had to its folders");
                        }
                        return;
                    }
                    Err(_) => ("it took too long", SETTLE),
                },
                () = leftovers.a_boot() => ("another VM boots", AFTER_BOOT),
            };
            tracing::warn!(why, after_ms = started.elapsed().as_millis() as u64, "{name} is killed as it cleans up after its VM: what it left is swept later");
            crate::tasks::kill_within(&mut child, crate::tasks::REAP).await;
            leftovers.owe(after);
        });
    });
    let _ = ending.await;
}

/// Ends the helper of a VM that did not come up. One that cleans up has given
/// the VM its folders by then, and is given the time to take them back.
async fn give_up(helper: Arc<Helper>, mut child: Child, leftovers: &Arc<Leftovers>) {
    if helper.cleans_up {
        helper.hang_up();
        end(helper, child, leftovers.clone(), EXIT_WITHIN).await;
    } else {
        crate::tasks::kill_within(&mut child, crate::tasks::REAP).await;
    }
}

/// How long a helper has to answer `boot`, from when it last said that it goes
/// on where it says so: on Windows each file of the VM's folders is given to
/// it one by one, or another VM is waited for that is given its own.
const BOOT_WITHIN: std::time::Duration = std::time::Duration::from_secs(60);
/// How long it has in all, however it goes on: over two million files, by what
/// 100,000 were measured to take (26 s).
const BOOT_MOST: std::time::Duration = std::time::Duration::from_secs(600);

/// Boots a VM through a helper: spawns it, asks it to `boot` with `params`
/// (answered within [`BOOT_WITHIN`], or [`BOOT_MOST`] while it goes on),
/// waits until its guest agent runs a command, and keeps it. `can_save`: the helper can save this VM's state. `cleans_up`:
/// it takes back what it gave the VM, and is believed when it says so
/// ([`Helper`]). What one that had to be killed left is `leftovers`' to sweep.
#[allow(clippy::too_many_arguments)]
pub async fn boot(program: &Path, name: &'static str, instance: &Path, socket: PathBuf, state: PathBuf, params: Value, clear_env: bool, can_save: bool, cleans_up: bool, leftovers: &Arc<Leftovers>) -> anyhow::Result<Box<dyn Running>> {
    let mut booting = leftovers.booting();
    let (helper, child) = Helper::spawn(program, name, &instance.join("helper.log"), clear_env, cleans_up)?;
    let answer = helper.call_while_it_goes_on("boot", params, BOOT_WITHIN, BOOT_MOST).await;
    // It has its folders now, or never will.
    booting.granted();
    let answer = match answer {
        Ok(answer) => answer,
        Err(err) => {
            booting.up();
            give_up(helper, child, leftovers).await;
            return Err(err);
        }
    };
    if let Err(err) = guest_answers(&socket, GUEST_START).await {
        let _ = helper.call("stop", json!({}), std::time::Duration::from_secs(5)).await;
        booting.up();
        give_up(helper, child, leftovers).await;
        return Err(err);
    }
    booting.up();
    Ok(Box::new(HelperVm { helper, child: Mutex::new(Some(child)), leftovers: leftovers.clone(), socket, state, restored: answer["restored"] == true, can_save }))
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
    leftovers: Arc<Leftovers>,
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
        if let Some(child) = child {
            end(self.helper.clone(), child, self.leftovers.clone(), EXIT_WITHIN).await;
        }
    }
}

impl Drop for HelperVm {
    fn drop(&mut self) {
        // Let go of with its helper not seen to its end: most often its VM
        // stopped by itself, and it cleans up now.
        let Some(mut child) = self.child.get_mut().unwrap_or_else(std::sync::PoisonError::into_inner).take() else { return };
        if self.helper.cleans_up
            && let Ok(runtime) = tokio::runtime::Handle::try_current()
        {
            // One whose VM still runs stops it, rather than be killed for not
            // having ended.
            self.helper.hang_up();
            runtime.spawn(end(self.helper.clone(), child, self.leftovers.clone(), EXIT_WITHIN));
            return;
        }
        // Killed as `child` goes (`kill_on_drop`), if it still runs.
        if matches!(child.try_wait(), Ok(None)) {
            tracing::warn!("{} still ran as its VM was let go of: it is killed", self.helper.name);
        }
        self.leftovers.owe(SETTLE);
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

/// How a helper is seen to its end, with stand-ins that say what
/// `pill-vm-krun` says on Windows.
#[cfg(all(test, unix))]
mod end_tests {
    use super::*;
    use std::time::Duration;

    const SOON: Duration = Duration::from_millis(300);

    struct World {
        dir: PathBuf,
        leftovers: Arc<Leftovers>,
    }

    impl World {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("pill-helper-end-{}", uuid::Uuid::new_v4().simple()));
            std::fs::create_dir_all(&dir).unwrap();
            let leftovers = Leftovers::new();
            leftovers.owed(true);
            Self { dir, leftovers }
        }

        /// A helper that says `events`, one after another each with what
        /// it does after it, then ends.
        fn helper(&self, steps: &[(&str, &str)]) -> (Arc<Helper>, Child) {
            self.helper_that(true, steps)
        }

        fn helper_that(&self, cleans_up: bool, steps: &[(&str, &str)]) -> (Arc<Helper>, Child) {
            let mut text = "#!/bin/sh\n".to_owned();
            for (event, then) in steps {
                if !event.is_empty() {
                    text.push_str(&format!("printf '\\000\\000\\000\\{:03o}%s' '{event}'\n", event.len()));
                }
                text.push_str(&format!("{then}\n"));
            }
            let path = self.dir.join(format!("helper-{}", uuid::Uuid::new_v4().simple()));
            std::fs::write(&path, text).unwrap();
            // Run by the shell: the file itself is never "busy".
            let mut command = Command::new("/bin/sh");
            command.arg(&path).stdin(Stdio::piped()).stdout(Stdio::piped()).kill_on_drop(true);
            Helper::start("stand-in", command, cleans_up).unwrap()
        }

        fn done(&self) -> PathBuf {
            self.dir.join("done")
        }
    }

    impl Drop for World {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    async fn until(what: impl Fn() -> bool) -> bool {
        for _ in 0..500 {
            if what() {
                return true;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        false
    }

    const CLEANING: &str = r#"{"event":"cleaning"}"#;

    #[tokio::test]
    async fn a_helper_still_cleaning_up_is_waited_for_by_no_one_and_not_killed() {
        let w = World::new();
        let done = format!("/bin/sleep 1; : > {}", w.done().display());
        let (helper, child) = w.helper(&[(CLEANING, &done), (r#"{"event":"cleaned","left":0}"#, "")]);
        let pid = child.id().unwrap() as i32;
        let started = std::time::Instant::now();
        end(helper, child, w.leftovers.clone(), SOON).await;
        assert!(started.elapsed() < Duration::from_millis(900), "{:?}", started.elapsed());
        assert!(!w.done().exists());
        assert!(until(|| w.done().exists()).await, "it was let finish");
        assert!(until(|| !crate::process::alive(pid)).await);
        assert_eq!(w.leftovers.owed(false), None, "nothing is left to sweep");
    }

    #[tokio::test]
    async fn a_helper_that_could_not_take_it_all_back_owes_a_sweep() {
        let w = World::new();
        let (helper, child) = w.helper(&[(CLEANING, ""), (r#"{"event":"cleaned","left":2}"#, "")]);
        end(helper, child, w.leftovers.clone(), Duration::from_secs(10)).await;
        assert!(w.leftovers.owed(false).is_some());
        // One that ended before it was done, whatever ended it.
        let w = World::new();
        let (helper, child) = w.helper(&[(CLEANING, "exit 1")]);
        end(helper, child, w.leftovers.clone(), Duration::from_secs(10)).await;
        assert!(w.leftovers.owed(false).is_some());
        // One that did owes none.
        let w = World::new();
        let (helper, child) = w.helper(&[(CLEANING, ""), (r#"{"event":"cleaned","left":0}"#, "")]);
        end(helper, child, w.leftovers.clone(), Duration::from_secs(10)).await;
        assert_eq!(w.leftovers.owed(false), None);
    }

    #[tokio::test]
    async fn a_helper_that_hangs_is_killed_and_a_sweep_owed() {
        let w = World::new();
        let (helper, child) = w.helper(&[("", "exec /bin/sleep 60")]);
        let pid = child.id().unwrap() as i32;
        end(helper, child, w.leftovers.clone(), SOON).await;
        assert!(!crate::process::alive(pid));
        assert!(w.leftovers.owed(false).is_some_and(|after| after <= SETTLE));
    }

    fn vm(w: &World, (helper, child): (Arc<Helper>, Child)) -> HelperVm {
        HelperVm { helper, child: Mutex::new(Some(child)), leftovers: w.leftovers.clone(), socket: w.dir.join("s"), state: w.dir.join("state"), restored: false, can_save: false }
    }

    #[tokio::test]
    async fn a_vm_that_stops_by_itself_is_gone_at_once_and_its_helper_cleans_up_to_the_end() {
        let w = World::new();
        let done = format!("/bin/sleep 1; : > {}", w.done().display());
        let vm = vm(&w, w.helper(&[(CLEANING, &done), (r#"{"event":"cleaned","left":0}"#, "")]));
        assert!(until(|| vm.gone().is_some()).await);
        assert!(!w.done().exists(), "not only once it is done");
        // As the manager lets go of one that is gone.
        drop(vm);
        assert!(until(|| w.done().exists()).await, "it was let finish");
        tokio::time::sleep(SOON).await;
        assert_eq!(w.leftovers.owed(false), None, "nothing is left to sweep");
    }

    #[tokio::test]
    async fn a_vm_let_go_of_while_it_runs_is_stopped_and_its_helper_let_clean_up() {
        let w = World::new();
        // Its VM runs until its input ends.
        let done = format!("/bin/cat > /dev/null; : > {}", w.done().display());
        let (helper, child) = w.helper(&[("", &done), (CLEANING, ""), (r#"{"event":"cleaned","left":0}"#, "")]);
        let (pid, started) = (child.id().unwrap() as i32, std::time::Instant::now());
        drop(vm(&w, (helper, child)));
        assert!(until(|| !crate::process::alive(pid)).await);
        assert!(w.done().exists() && started.elapsed() < EXIT_WITHIN, "killed after {:?}", started.elapsed());
        tokio::time::sleep(SOON).await;
        assert_eq!(w.leftovers.owed(false), None, "nothing is left to sweep");
    }

    #[tokio::test]
    async fn a_vm_let_go_of_takes_its_helper_with_it() {
        let w = World::new();
        let (helper, child) = w.helper_that(false, &[("", "exec /bin/sleep 60")]);
        let pid = child.id().unwrap() as i32;
        drop(vm(&w, (helper, child)));
        assert!(until(|| !crate::process::alive(pid)).await);
    }

    #[tokio::test]
    async fn a_helper_given_up_on_is_told_to_stop_and_let_clean_up() {
        let w = World::new();
        // Until its input ends.
        let done = format!("/bin/cat > /dev/null; : > {}", w.done().display());
        let (helper, child) = w.helper(&[("", &done), (CLEANING, ""), (r#"{"event":"cleaned","left":0}"#, "")]);
        let started = std::time::Instant::now();
        give_up(helper.clone(), child, &w.leftovers).await;
        assert!(w.done().exists() && started.elapsed() < Duration::from_secs(4), "{:?}", started.elapsed());
        assert_eq!(w.leftovers.owed(false), None);
        assert!(helper.call("stop", json!({}), SOON).await.is_err(), "nothing more is asked of it");
    }

    /// Where the helper is the VMM itself, a guest that took it over says
    /// what it likes: it is killed on time all the same.
    #[tokio::test]
    async fn a_helper_that_does_not_clean_up_is_killed_on_time_whatever_it_says() {
        let w = World::new();
        let (helper, child) = w.helper_that(false, &[(CLEANING, ""), (r#"{"event":"cleaned","left":0}"#, "exec /bin/sleep 60")]);
        let pid = child.id().unwrap() as i32;
        // It has said both by the time it is stopped.
        tokio::time::sleep(SOON).await;
        let started = std::time::Instant::now();
        end(helper, child, w.leftovers.clone(), SOON).await;
        assert!(!crate::process::alive(pid), "it lives on");
        assert!(started.elapsed() < Duration::from_secs(5), "{:?}", started.elapsed());
    }

    const PROGRESS: &str = r#"{"event":"progress"}"#;
    const ANSWER: &str = r#"{"id":1,"result":{"up":true}}"#;

    /// How a `boot` with a second to answer, or `most` while it goes on, went,
    /// and how long that took.
    async fn asked(helper: &Helper, most: Duration) -> (Result<Value, String>, Duration) {
        let started = std::time::Instant::now();
        let said = helper.call_while_it_goes_on("boot", json!({}), Duration::from_secs(1), most).await;
        (said.map_err(|err| err.to_string()), started.elapsed())
    }

    #[tokio::test]
    async fn a_helper_that_goes_on_is_waited_for_past_the_time_a_silent_one_is() {
        let w = World::new();
        let goes_on = [(PROGRESS, "/bin/sleep 0.3"); 7];
        let (helper, _child) = w.helper(&[&goes_on[..], &[(ANSWER, "exec /bin/sleep 60")]].concat());
        let (said, took) = asked(&helper, Duration::from_secs(60)).await;
        assert_eq!(said.unwrap(), json!({ "up": true }));
        assert!(took > Duration::from_secs(2), "{took:?}");
        // One that stops saying so is not.
        let (helper, _child) = w.helper(&[&goes_on[..2], &[("", "exec /bin/sleep 60")]].concat());
        let (said, took) = asked(&helper, Duration::from_secs(60)).await;
        assert_eq!(said.unwrap_err(), "stand-in did not answer boot in time");
        assert!(took < Duration::from_secs(20), "{took:?}");
    }

    #[tokio::test]
    async fn a_helper_that_goes_on_for_ever_or_ends_is_waited_for_no_longer() {
        let w = World::new();
        let (helper, _child) = w.helper(&[(PROGRESS, "/bin/sleep 0.3"); 100]);
        let (said, took) = asked(&helper, Duration::from_secs(2)).await;
        assert_eq!(said.unwrap_err(), "stand-in still went on with boot after 2 s, and is given no longer");
        assert!(took < Duration::from_secs(20), "{took:?}");
        // One that ends is heard of at once.
        let (helper, _child) = w.helper(&[(PROGRESS, "/bin/sleep 0.8; exit 1")]);
        let (said, _) = asked(&helper, Duration::from_secs(60)).await;
        assert_eq!(said.unwrap_err(), "stand-in ended before answering boot");
        // One that is the VMM itself is not believed.
        let (helper, _child) = w.helper_that(false, &[(PROGRESS, "/bin/sleep 0.3"); 100]);
        let (said, _) = asked(&helper, Duration::from_secs(60)).await;
        assert_eq!(said.unwrap_err(), "stand-in did not answer boot in time");
    }

    #[tokio::test]
    async fn cleaning_up_gives_way_to_a_vm_that_boots() {
        let w = World::new();
        let (helper, child) = w.helper(&[(CLEANING, "exec /bin/sleep 60")]);
        let pid = child.id().unwrap() as i32;
        end(helper, child, w.leftovers.clone(), SOON).await;
        assert!(crate::process::alive(pid));
        let boot = w.leftovers.booting();
        assert!(until(|| !crate::process::alive(pid) && w.leftovers.owed(false).is_some()).await);
        assert!(w.leftovers.owed(false).is_some_and(|after| after > SETTLE), "once the boot had its time");
        boot.up();
    }

    #[tokio::test]
    async fn a_caller_let_go_of_leaves_the_helper_its_time() {
        let w = World::new();
        let done = format!("/bin/sleep 1; : > {}", w.done().display());
        let (helper, child) = w.helper(&[(CLEANING, &done)]);
        let ending = end(helper, child, w.leftovers.clone(), Duration::from_secs(10));
        assert!(tokio::time::timeout(Duration::from_millis(100), ending).await.is_err());
        assert!(until(|| w.done().exists()).await, "it was let finish");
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
        let (_helper, child) = Helper::spawn(&program, "cmd", &dir.join("helper.log"), false, false).unwrap();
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
