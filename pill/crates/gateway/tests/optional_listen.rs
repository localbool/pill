//! Addresses the gateway listens on where it can (`listen_optional`): one
//! another program holds is passed over, said loudly and kept in
//! `Gateway::failed_optional`, and the gateway serves on `listen` all the
//! same. `listen` itself is never passed over.

mod common;

use std::io::{BufRead, BufReader};
use std::net::{SocketAddr, TcpListener};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};

use common::*;
use pill_gateway::memory::MemoryHub;
use pill_gateway::{Config, FailedListener, Gateway};

/// A loopback address another program holds now, and what holds it.
fn held() -> (SocketAddr, TcpListener) {
    let holder = TcpListener::bind("127.0.0.1:0").unwrap();
    (holder.local_addr().unwrap(), holder)
}

/// A loopback address nothing holds now.
fn free() -> SocketAddr {
    TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap()
}

/// `attempt` with addresses that were free, again with others where one was
/// taken meanwhile by something else on this machine (another test): a
/// free port is free only until someone takes it.
fn with_free_ports<T>(mut attempt: impl FnMut() -> Option<T>) -> T {
    for _ in 0..10 {
        if let Some(done) = attempt() {
            return done;
        }
    }
    panic!("no free ports could be had ten times over");
}

fn config(listen: Vec<SocketAddr>, listen_optional: Vec<SocketAddr>) -> Config {
    Config {
        listen,
        listen_optional,
        workers: 1,
        batch_every_ms: 20,
        ..Config::default()
    }
}

#[test]
fn an_optional_address_another_program_holds_is_passed_over_and_the_gateway_serves_on_its_own() {
    let a = Standin::start(|_, _| messages_whole());
    let (taken, _holder) = held();
    let world = World::start(vec![account("a", "messages", a.addr)], |config| {
        config.listen_optional = vec![taken];
    });
    // It listens where it must, and only there.
    assert_eq!(world.gateway.addrs(), &[world.addr]);
    let failed = world.gateway.failed_optional();
    assert_eq!(failed.len(), 1, "{failed:?}");
    assert_eq!(failed[0].addr, taken);
    assert!(!failed[0].error.is_empty());
    // And serves there.
    let token = world.thread(1);
    let reply = run(ask_messages(world.addr, &token, false));
    assert_eq!(reply.status, 200, "{}", reply.text());
    assert_eq!(a.seen().len(), 1);
}

#[test]
fn an_optional_address_that_is_free_is_listened_on_and_served() {
    let a = Standin::start(|_, _| messages_whole());
    let (world, extra) = with_free_ports(|| {
        let extra = free();
        let world = World::start(vec![account("a", "messages", a.addr)], |config| {
            config.listen_optional = vec![extra];
        });
        world.gateway.failed_optional().is_empty().then_some((world, extra))
    });
    assert_eq!(world.gateway.addrs(), &[world.addr, extra]);
    assert!(world.gateway.failed_optional().is_empty());
    let token = world.thread(1);
    let reply = run(ask_messages(extra, &token, false));
    assert_eq!(reply.status, 200, "{}", reply.text());
}

#[test]
fn an_address_of_its_own_that_another_program_holds_still_stops_it_starting() {
    let (taken, _holder) = held();
    let why = Gateway::start(config(vec![taken], vec![free()]), MemoryHub::default().hub())
        .err()
        .expect("a gateway that cannot have its own address does not start");
    assert!(why.starts_with(&format!("cannot listen on {taken}")), "{why}");
}

#[test]
fn optional_addresses_alone_are_nowhere_to_listen() {
    let why = Gateway::start(config(Vec::new(), vec![free()]), MemoryHub::default().hub())
        .err()
        .expect("a gateway with no address of its own does not start");
    assert!(why.starts_with("no address to listen on"), "{why}");
}

#[test]
fn an_optional_address_it_already_listens_on_is_not_bound_twice() {
    let (gateway, own, extra) = with_free_ports(|| {
        let (own, extra) = (free(), free());
        let gateway = Gateway::start(
            config(vec![own], vec![own, extra, extra]),
            MemoryHub::default().hub(),
        )
        .ok()?;
        // Taken by another test meanwhile: not what is tried here.
        if gateway.failed_optional().iter().any(|f| f.error.contains("in use")) && !gateway.addrs().contains(&extra) {
            gateway.stop();
            return None;
        }
        Some((gateway, own, extra))
    });
    assert_eq!(gateway.addrs(), &[own, extra]);
    assert!(
        gateway.failed_optional().is_empty(),
        "{:?}",
        gateway.failed_optional()
    );
    gateway.stop();
}

#[test]
fn a_setup_from_before_optional_addresses_reads_as_none() {
    let config: Config = serde_json::from_str(r#"{ "listen": ["127.0.0.1:0"] }"#).unwrap();
    assert!(config.listen_optional.is_empty());
    let config: Config = serde_json::from_str(
        r#"{ "listen": ["100.64.0.1:7422"], "listen_optional": ["127.0.0.1:7422"] }"#,
    )
    .unwrap();
    assert_eq!(
        config.listen_optional,
        vec!["127.0.0.1:7422".parse::<SocketAddr>().unwrap()]
    );
    let failed = FailedListener {
        addr: "127.0.0.1:7422".parse().unwrap(),
        error: "Address already in use (os error 98)".into(),
    };
    let back: FailedListener =
        serde_json::from_str(&serde_json::to_string(&failed).unwrap()).unwrap();
    assert_eq!(back, failed);
}

// ------------------------------------------------------------- the program

fn room(name: &str) -> PathBuf {
    let dir = Path::new(env!("CARGO_TARGET_TMPDIR"))
        .join(format!("optional-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// A program started here, killed when dropped: a test that fails before
/// it is done with it leaves nothing running.
struct KillOnDrop(Option<Child>);

impl KillOnDrop {
    fn child(&mut self) -> &mut Child {
        self.0.as_mut().expect("the program is there")
    }

    /// Kills it and gives what it wrote to stderr.
    fn end(mut self) -> String {
        let mut child = self.0.take().expect("the program is there");
        let _ = child.kill();
        let out = child.wait_with_output().unwrap();
        String::from_utf8_lossy(&out.stderr).into_owned()
    }
}

impl Drop for KillOnDrop {
    fn drop(&mut self) {
        if let Some(mut child) = self.0.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

/// The program, its optional address held by another program, starts, says
/// which it could not have on its first line (and nothing of it where it
/// had them all), and serves on its own address.
#[test]
fn the_program_says_which_optional_address_it_could_not_have_and_serves_all_the_same() {
    let dir = room("program");
    let (taken, _holder) = held();
    let mut said_lines = Vec::new();
    for optional in [vec![taken], Vec::new()] {
        let setup = dir.join("setup.json");
        let file = serde_json::json!({
            "gateway": {
                "listen": ["127.0.0.1:0"],
                "listen_optional": optional,
                "workers": 1,
            },
            "accounts": [],
            "threads": [],
            "state": dir.join("state.json"),
            "usage": dir.join("usage.ndjson"),
        });
        std::fs::write(&setup, serde_json::to_vec_pretty(&file).unwrap()).unwrap();
        let mut child = KillOnDrop(Some(
            Command::new(gateway_program())
                .arg(&setup)
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .unwrap(),
        ));
        let mut line = String::new();
        BufReader::new(child.child().stdout.take().unwrap())
            .read_line(&mut line)
            .unwrap();
        let said: serde_json::Value =
            serde_json::from_str(&line).expect("the program says where it listens");
        let own: SocketAddr = said["listen"][0].as_str().unwrap().parse().unwrap();
        assert_eq!(said["listen"].as_array().unwrap().len(), 1, "{said}");
        // It is serving: an unknown token is answered, not cut off.
        let reply = run(ask_messages(own, "no-such-token", false));
        assert!(reply.status >= 400 && !reply.broken, "{}", reply.status);
        assert!(child.child().try_wait().unwrap().is_none(), "the program ended");
        said_lines.push((said, child.end()));
    }
    let (degraded, warned) = &said_lines[0];
    assert_eq!(degraded["failed_optional"][0]["addr"], taken.to_string(), "{degraded}");
    assert!(degraded["failed_optional"][0]["error"].as_str().is_some_and(|e| !e.is_empty()));
    assert!(
        warned.contains("WARNING") && warned.contains(&taken.to_string()),
        "{warned}"
    );
    let (whole, _) = &said_lines[1];
    assert!(whole.get("failed_optional").is_none(), "{whole}");
    let _ = std::fs::remove_dir_all(&dir);
}
