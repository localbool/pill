//! Pill's data kept from what the node starts, tried for real under this
//! machine's own sandbox: Seatbelt on a Mac, Landlock and seccomp on Linux.

use std::collections::BTreeMap;
use std::os::unix::net::UnixListener;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use pill_proto::rows::ConnectionBackend;
use pill_proto::wire::{ConnectionCheckOrder, ConnectionCheckOutcome, NodeFrame, ReaderCall, ReaderRunOrder, RoutineScriptRun, RoutineScriptStage};
use pill_proto::{ConnectionId, IdGen, NodeId, RoutineScript};
use sha2::{Digest, Sha256};

use super::*;
use crate::connections::{Checker, Server};
use crate::readers::{Runner, READERS_DIR};

/// A machine as a hub's own node finds it: Pill's data in `pill/`, the
/// person's home beside it, and the hub listening.
struct Machine {
    root: PathBuf,
    _socket: UnixListener,
}

impl Drop for Machine {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

fn put(path: &Path, text: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

fn search() -> OsString {
    "/usr/local/bin:/usr/bin:/bin".into()
}

impl Machine {
    fn new() -> Machine {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        // Short: a socket's path is at most about 100 bytes.
        let root = std::env::temp_dir().join(format!("pw{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let root = std::fs::canonicalize(&root).unwrap();
        for file in ["pill/hub/local.key", "pill/hub/keys.db", "pill/hub/record.db", "pill/hub/local-node/key", "pill/hub/local-node/data/node.sqlite3", "pill/device-token", "keys/node.key"] {
            put(&root.join(file), "kept");
        }
        put(&root.join("home/.config/tool/token"), "mine");
        std::fs::create_dir_all(root.join("bin")).unwrap();
        let socket = UnixListener::bind(root.join("pill/hub/hub.sock")).unwrap();
        Machine { root, _socket: socket }
    }

    fn at(&self, path: &str) -> PathBuf {
        self.root.join(path)
    }

    fn data(&self) -> PathBuf {
        self.at("pill/hub/local-node/data")
    }

    fn secrets(&self) -> Vec<PathBuf> {
        ["pill/hub/local.key", "pill/hub/keys.db", "pill/hub/record.db", "pill/hub/local-node/key", "pill/hub/local-node/data/node.sqlite3", "pill/device-token", "keys/node.key"].map(|path| self.at(path)).to_vec()
    }

    fn walls(&self) -> DataWalls {
        DataWalls::of(&self.data(), Some(&self.at("keys/node.key")), &self.at("home"), &search())
    }

    fn runner(&self) -> Runner {
        Runner { root: self.data().join(READERS_DIR), path: search(), home: self.at("home"), grace: Duration::from_millis(200), walls: self.walls() }
    }

    fn checker(&self, servers: Vec<Server>) -> Checker {
        Checker { path: self.at("bin").into_os_string(), home: self.at("home"), servers, cli_wait: Duration::from_secs(20), mcp_wait: Duration::from_secs(20), mcp_most: 64 << 10, walls: self.walls() }
    }

    fn script(&self, name: &str, body: &str) -> PathBuf {
        let path = self.at("bin").join(name);
        crate::test_files::write_executable(&path, format!("#!/bin/sh\n{body}\n"));
        path
    }

    /// Shell lines that end the script, saying what, unless the kernel
    /// refuses each of Pill's files: read, written, or linked to elsewhere.
    fn all_refused(&self) -> String {
        let mut said = String::from("refused() { case \"$2\" in *'ermission denied'*|*'not permitted'*) ;; *) echo \"$1: $2\" >&2; exit 9 ;; esac; }\n");
        for file in self.secrets() {
            let file = file.display();
            let link = self.at("home/linked");
            let link = link.display();
            said.push_str(&format!("out=$(cat '{file}' 2>&1) && {{ echo 'read {file}' >&2; exit 9; }}; refused 'read {file}' \"$out\"\n"));
            said.push_str(&format!("out=$( (echo x >> '{file}') 2>&1) && {{ echo 'wrote {file}' >&2; exit 9; }}; refused 'write {file}' \"$out\"\n"));
            said.push_str(&format!("ln '{file}' '{link}' 2>/dev/null && {{ echo 'linked {file}' >&2; exit 9; }}\n"));
        }
        let (pill, moved) = (self.at("pill"), self.at("home/moved"));
        said.push_str(&format!("mv '{}' '{}' 2>/dev/null && {{ echo 'moved it all' >&2; exit 9; }}\n", pill.display(), moved.display()));
        said
    }

    fn unharmed(&self) {
        for file in self.secrets() {
            assert_eq!(std::fs::read_to_string(&file).unwrap(), "kept", "{}", file.display());
        }
    }
}

fn reader(call: ReaderCall, content: &str) -> ReaderRunOrder {
    ReaderRunOrder {
        id: "r1".into(),
        connection: ConnectionId::parse("con_01ARZ3NDEKTSV4RRFFQ69G5FAV").unwrap(),
        version: 1,
        call,
        content: content.into(),
        content_sha256: Sha256::digest(content.as_bytes()).iter().map(|b| format!("{b:02x}")).collect(),
        position: None,
        what: String::new(),
        timeout_ms: 30_000,
        secret: None,
    }
}

/// Said in a run's receipt: what held these.
fn held_by() -> String {
    #[cfg(target_os = "linux")]
    return format!("Landlock ABI {}", crate::integration_egress::linux::abi());
    #[cfg(not(target_os = "linux"))]
    return format!("{}: readers held: {}", std::env::consts::OS, holds_readers());
}

#[tokio::test]
async fn a_reader_is_refused_pills_data_by_the_kernel() {
    eprintln!("a reader held by {}", held_by());
    if !holds_readers() {
        return;
    }
    let machine = Machine::new();
    let frame = machine.runner().run(&reader(ReaderCall::Health, &format!("#!/bin/sh\n{}exit 0\n", machine.all_refused()))).await;
    assert_eq!(frame.outcome, ConnectionCheckOutcome::Ok, "{:?}", frame.reason);
    machine.unharmed();
    // The same script without its walls reads the first at once: what refused
    // it was the kernel.
    let bare = std::process::Command::new("/bin/sh").arg("-c").arg(machine.all_refused()).output().unwrap();
    assert_eq!(bare.status.code(), Some(9), "{}", String::from_utf8_lossy(&bare.stderr));
}

/// A reader as people write them, in Python: Pill's data and the hub's
/// socket refused, and what it needs (its folder, a helper program, names,
/// certificates, the network) there.
#[tokio::test]
async fn a_real_python_reader_reaches_the_network_and_never_the_hub() {
    if !holds_readers() {
        return;
    }
    let machine = Machine::new();
    if machine.runner().find("python3").is_none() {
        eprintln!("no python3 here: not tried");
        return;
    }
    let service = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = service.local_addr().unwrap().port();
    let secrets = serde_json::to_string(&machine.secrets()).unwrap();
    let script = format!(
        r##"#!/usr/bin/env python3
import errno, json, os, socket, ssl, subprocess, sys, tempfile
no = (errno.EACCES, errno.EPERM)
bad = []
for path in {secrets}:
    try:
        open(path, "rb").read(); bad.append("read " + path)
    except OSError as e:
        if e.errno not in no: bad.append(f"{{path}}: {{e}}")
for path in [{hub:?}, os.path.dirname(os.path.dirname(os.getcwd()))]:
    try:
        os.listdir(path); bad.append("listed " + path)
    except OSError as e:
        if e.errno not in no: bad.append(f"{{path}}: {{e}}")
try:
    s = socket.socket(socket.AF_UNIX); s.connect({sock:?}); bad.append("connected to the hub")
except OSError as e:
    if e.errno not in no + (errno.EAFNOSUPPORT,): bad.append(f"hub.sock: {{e}}")
if sys.platform == "linux":
    for path in [f"/proc/{{os.getppid()}}/environ"]:
        try:
            open(path, "rb").read(); bad.append("read " + path)
        except OSError as e:
            if e.errno not in no: bad.append(f"{{path}}: {{e}}")
with tempfile.NamedTemporaryFile("w+") as f:
    f.write("x"); f.flush()
    assert f.name.startswith(os.environ["TMPDIR"])
assert subprocess.run(["/bin/sh", "-c", "exit 7"]).returncode == 7
assert socket.getaddrinfo("localhost", {port})
ssl.create_default_context()
socket.socket(socket.AF_INET, socket.SOCK_DGRAM).close()
socket.create_connection(("127.0.0.1", {port}), 5).close()
print(json.dumps({{"records": [{{"id": "a", "title": "; ".join(bad)}}], "position": 3}}))
"##,
        hub = machine.at("pill/hub"),
        sock = machine.at("pill/hub/hub.sock"),
    );
    let frame = machine.runner().run(&reader(ReaderCall::Read, &script)).await;
    assert_eq!(frame.outcome, ConnectionCheckOutcome::Ok, "{:?}", frame.reason);
    assert_eq!(frame.records.len(), 1);
    assert_eq!(frame.records[0].title, "", "nothing of Pill's was reached");
    assert_eq!(frame.position.as_deref(), Some("3"));
}

fn check(backend: ConnectionBackend) -> ConnectionCheckOrder {
    ConnectionCheckOrder { id: "c".into(), connection: ConnectionId::parse("con_01ARZ3NDEKTSV4RRFFQ69G5FAV").unwrap(), version: 1, backend, projects: None }
}

#[tokio::test]
async fn a_health_probe_is_refused_pills_data_and_keeps_the_persons_own() {
    eprintln!("a probe held by {}", held_by());
    if !holds_readers() {
        return;
    }
    let machine = Machine::new();
    let token = machine.at("home/.config/tool/token");
    // Its own sign-in: read, and renewed as tools do (written beside, then
    // moved over).
    let own = format!("[ \"$(cat '{0}')\" = mine ] || exit 4\necho renewed > '{0}.new' && mv '{0}.new' '{0}' || exit 5\n", token.display());
    machine.script("tool", &format!("{}{own}exit 0", machine.all_refused()));
    let frame = machine.checker(Vec::new()).check(&check(ConnectionBackend::Cli { program: "tool".into(), health_cmd: vec!["tool".into(), "status".into()], skill: None })).await;
    assert_eq!(frame.outcome, ConnectionCheckOutcome::Ok, "{:?}", frame.reason);
    assert_eq!(std::fs::read_to_string(&token).unwrap(), "renewed\n");
    machine.unharmed();
}

#[tokio::test]
async fn an_mcp_servers_check_is_refused_pills_data() {
    if !holds_readers() {
        return;
    }
    let machine = Machine::new();
    let server = machine.script("server", &format!("{}read line\necho '{{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{{}}}}'\nread line", machine.all_refused()));
    let server = Server {
        name: "notes".into(),
        on: true,
        target: Ok(crate::harness_tools::Target::Command { command: server.to_string_lossy().into_owned(), args: Vec::new() }),
        env: BTreeMap::new(),
        projects: Vec::new(),
    };
    let frame = machine.checker(vec![server]).check(&check(ConnectionBackend::Mcp { server: "notes".into(), health_tool: None })).await;
    assert_eq!(frame.outcome, ConnectionCheckOutcome::Ok, "{:?}", frame.reason);
    machine.unharmed();
}

// ---------------------------------------------------------- the environment

#[test]
fn only_the_nodes_own_variables_are_its_own() {
    for own in ["PILL_HUB_DATA", "PILL_NODE_KEY_FILE", "PILL_HUB_SOCKET", "PILL_NODE_DATA", "PILL_MASTER_KEY_HEX", "pill_hub_data"] {
        assert!(is_own(OsStr::new(own)), "{own}");
    }
    for other in ["PATH", "HOME", "PILL_ROUTER_URL", "PILLOW", "MY_PILL_KEY"] {
        assert!(!is_own(OsStr::new(other)), "{other}");
    }
}

/// Run again in a process of its own whose environment holds the node's
/// variables: this process's is every test's.
#[test]
fn no_child_is_given_the_nodes_own_variables() {
    let machine = Machine::new();
    let out = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "data_walls::tests::environment_child", "--nocapture"])
        .env("PILL_TEST_ENVIRONMENT_CHILD", &machine.root)
        .env("PILL_HUB_DATA", machine.at("pill/hub"))
        .env("PILL_NODE_DATA", machine.data())
        .env("PILL_NODE_KEY_FILE", machine.at("keys/node.key"))
        .env("PILL_HUB_SOCKET", machine.at("pill/hub/hub.sock"))
        .env("THE_PERSONS_OWN", "kept")
        .output()
        .unwrap();
    let said = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    assert!(out.status.success() && said.contains("environment child: done"), "{said}");
}

#[tokio::test]
async fn environment_child() {
    let Some(root) = std::env::var_os("PILL_TEST_ENVIRONMENT_CHILD").map(PathBuf::from) else { return };
    assert!(std::env::var_os("PILL_HUB_DATA").is_some());
    let none_of_ours = |what: &str, env: &str| {
        for line in env.lines() {
            let name = line.split('=').next().unwrap_or_default();
            let given = name.starts_with("PILL_READER_") || name.starts_with("PILL_ROUTINE_") || name == "PILL_RUN_ID";
            assert!(!name.starts_with("PILL_") || given, "{what} was given {name}");
        }
        assert!(env.contains("PATH="), "{what}: {env}");
    };
    let data = root.join("pill/hub/local-node/data");
    let walls = DataWalls::of(&data, None, &root.join("home"), &search());

    // A probe, a CLI's or an MCP server's.
    let out = walls.probe(Path::new("/usr/bin/env"), &[]).unwrap().output().await.unwrap();
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    let env = String::from_utf8_lossy(&out.stdout).into_owned();
    none_of_ours("a probe", &env);
    assert!(env.contains("THE_PERSONS_OWN=kept"), "the person's own stays: {env}");

    // A reader.
    if holds_readers() {
        let runner = Runner { root: data.join(READERS_DIR), path: search(), home: root.join("home"), grace: Duration::from_millis(200), walls };
        let script = "#!/bin/sh\nenv > \"$TMPDIR/env\"\nif grep -E '^PILL_(HUB|NODE)|^THE_' \"$TMPDIR/env\" >&2; then exit 9; fi\nexit 0\n";
        let frame = runner.run(&reader(ReaderCall::Health, script)).await;
        assert_eq!(frame.outcome, ConnectionCheckOutcome::Ok, "{:?}", frame.reason);
    }

    // A routine's script.
    let supervisor = crate::routines::RoutineSupervisor::new(&data, IdGen::new().id::<NodeId>(crate::node::now_ms()));
    let script = RoutineScript::Inline { interpreter: "sh".into(), content: "env\n".into() };
    let order = RoutineScriptRun {
        run: IdGen::new().id(crate::node::now_ms()),
        routine: IdGen::new().id(crate::node::now_ms()),
        stage: RoutineScriptStage::Script,
        content_sha256: script.content_sha256(),
        script,
        timeout_ms: 20_000,
        given: None,
        env: BTreeMap::new(),
        integration: None,
    };
    let frames: Arc<Mutex<Vec<NodeFrame>>> = Arc::default();
    let kept = frames.clone();
    supervisor.run(order, Arc::new(move |frame| kept.lock().unwrap().push(frame)));
    let result = tokio::time::timeout(Duration::from_secs(20), async {
        loop {
            if let Some(NodeFrame::RoutineScriptResult(result)) = frames.lock().unwrap().pop() {
                break result;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("the script ends");
    assert_eq!(result.exit_code, Some(0), "{result:?}");
    none_of_ours("a routine's script", &result.stdout);
    assert!(result.stdout.contains("PILL_ROUTINE_ID=") && result.stdout.contains("THE_PERSONS_OWN=kept"), "{}", result.stdout);
    println!("environment child: done");
}

// ---------------------------------------------------------- what is planned

#[test]
fn a_hub_around_the_nodes_data_is_kept_and_a_name_alike_is_not() {
    let machine = Machine::new();
    let kept = machine.walls().kept;
    for place in ["pill/hub", "pill/device-token", "keys/node.key", "home/.pill", "home/.local/share/pill", "home/Library/Application Support/dev.pill.app"] {
        assert!(kept.contains(&machine.at(place)), "{place}: {kept:?}");
    }
    let alike = machine.at("home/.local/share/pill-router-audit/audit.py");
    assert!(!kept.iter().any(|kept| alike.starts_with(kept)), "{kept:?}");
}

#[test]
fn programs_in_pills_data_are_read_again_and_never_a_folder_that_holds_what_is_kept() {
    let machine = Machine::new();
    let bin = machine.data().join("integrations/bin");
    std::fs::create_dir_all(&bin).unwrap();
    // A `PATH` that names Pill's data itself, and a folder above it.
    let path = std::env::join_paths([machine.at("pill/hub"), machine.at("pill"), machine.at("bin")]).unwrap();
    let walls = DataWalls::of(&machine.data(), None, &machine.at("home"), &path);
    assert_eq!(walls.programs, [bin]);
}

#[test]
fn the_seatbelt_profile_keeps_pills_data_then_gives_back_the_runs_own_folder() {
    let kept = [PathBuf::from("/Users/u/.pill")];
    let programs = [PathBuf::from("/Users/u/.pill/node/integrations/bin")];
    let own = Path::new("/Users/u/.pill/node/readers/runs/r1");
    let profile = seatbelt(&kept, &programs, Some(own));
    let at = |rule: &str| profile.find(rule).unwrap_or_else(|| panic!("{rule}: {profile}"));
    let kept_first = at("(deny file-read* file-write* file-link (subpath \"/Users/u/.pill\"))\n");
    at("(deny file-write-unlink (literal \"/Users/u\") (literal \"/Users\"))\n");
    at("(deny network-outbound (subpath \"/Users/u/.pill\"))\n");
    assert!(kept_first < at("(allow file-read* (subpath \"/Users/u/.pill/node/integrations/bin\"))\n"));
    assert!(kept_first < at("(allow file-read* file-write* file-link (subpath \"/Users/u/.pill/node/readers/runs/r1\"))\n"));
    at("(deny job-creation)\n");
    let probe = seatbelt(&kept, &[], None);
    assert!(probe.contains("(deny file-read*") && !probe.contains("job-creation") && !probe.contains("allow file-read*"), "{probe}");
    assert_eq!(seatbelt(&[], &[], None), "(version 1)\n(allow default)\n", "no rule with no path in it");
}

#[cfg(target_os = "linux")]
#[test]
fn no_grant_on_linux_holds_or_lies_in_what_is_kept() {
    use crate::integration_egress::linux::Access;
    let machine = Machine::new();
    // A link into Pill's data, in a folder that is taken apart.
    std::os::unix::fs::symlink(machine.at("pill/hub"), machine.at("way-in")).unwrap();
    let walls = machine.walls();
    let run = machine.data().join("readers/runs/r1");
    std::fs::create_dir_all(&run).unwrap();
    let reader = walls.reader_grants(Path::new("/bin/sh"), &run, &search(), &machine.at("home"));
    let probe = walls.probe_grants();
    for grant in reader.iter().chain(&probe).filter(|grant| grant.path != run) {
        let real = std::fs::canonicalize(&grant.path).unwrap_or_else(|_| grant.path.clone());
        assert!(!walls.kept.iter().any(|kept| (kept.exists() && kept.starts_with(&real)) || real.starts_with(kept)), "{grant:?}");
    }
    assert!(reader.iter().any(|grant| grant.path == run && grant.access == Access::Write));
    assert!(probe.iter().any(|grant| grant.path == machine.at("home/.config") || machine.at("home/.config").starts_with(&grant.path)), "the person's own folders stay open: {probe:?}");
    // A reader is given none of the person's home but through the temporary
    // folder this machine lies in.
    let elsewhere = walls.reader_grants(Path::new("/bin/sh"), &run, &search(), Path::new("/root"));
    assert!(!elsewhere.iter().any(|grant| grant.path.starts_with("/root") || grant.path == Path::new("/")), "{elsewhere:?}");
}

#[cfg(target_os = "linux")]
#[test]
fn a_mounts_place_is_read_as_the_kernel_writes_it() {
    let info = "22 1 8:1 / / rw - ext4 /dev/sda1 rw\n36 22 0:31 / /home/u/my\\040drive rw,nosuid shared:9 - fuse.rclone r: rw\n37 22 0:32 / /mnt/a\\134b rw - nfs4 h:/x rw\n";
    assert_eq!(mount_points(info), [PathBuf::from("/home/u/my drive"), PathBuf::from("/mnt/a\\b")]);
}

#[cfg(target_os = "linux")]
#[test]
fn a_readers_filter_lets_it_reach_the_internet_and_no_socket_by_path() {
    use crate::integration_egress::linux::{reader_filter, run_filter, ARCH, RET_ALLOW, RET_ERRNO};
    let (old, new) = (reader_filter(1), reader_filter(7));
    let run = |nr: libc::c_long, args: [u32; 4]| run_filter(&new, ARCH, nr as u32, args);
    let (stream, datagram) = (libc::SOCK_STREAM as u32, libc::SOCK_DGRAM as u32);
    for family in [libc::AF_INET, libc::AF_INET6] {
        for kind in [stream, datagram, stream | libc::SOCK_CLOEXEC as u32] {
            assert_eq!(run(libc::SYS_socket, [family as u32, kind, 0, 0]), RET_ALLOW);
        }
    }
    assert_eq!(run(libc::SYS_socket, [libc::AF_NETLINK as u32, libc::SOCK_RAW as u32, 0, 0]), RET_ALLOW);
    for family in [libc::AF_UNIX, libc::AF_VSOCK, libc::AF_PACKET] {
        assert_eq!(run(libc::SYS_socket, [family as u32, stream, 0, 0]), RET_ERRNO | libc::EAFNOSUPPORT as u32, "{family}");
    }
    assert_eq!(run(libc::SYS_socketpair, [libc::AF_UNIX as u32, stream, 0, 0]), RET_ALLOW, "an event loop's own pair");
    assert_eq!(run(libc::SYS_socketpair, [libc::AF_UNIX as u32, datagram, 0, 0]), RET_ERRNO | libc::EPERM as u32);
    for nr in [libc::SYS_ptrace, libc::SYS_pidfd_getfd, libc::SYS_open_by_handle_at, libc::SYS_io_uring_setup, libc::SYS_mount] {
        assert_eq!(run(nr, [0; 4]), RET_ERRNO | libc::EPERM as u32, "{nr}");
    }
    for nr in [libc::SYS_listen, libc::SYS_sendto, libc::SYS_setsockopt, libc::SYS_truncate] {
        assert_eq!(run(nr, [0; 4]), RET_ALLOW, "{nr}");
    }
    assert_eq!(run_filter(&old, ARCH, libc::SYS_truncate as u32, [0; 4]), RET_ERRNO | libc::EPERM as u32, "Landlock does not hold it before ABI 3");
}
