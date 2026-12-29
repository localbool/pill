//! What pill-vm-net.exe is started with on Windows, apart from starting it
//! (`windows.rs`), so that its tests run on every system.

use std::path::Path;

use serde_json::Value;

use super::text;

/// The longest path an AF_UNIX socket takes on Windows (Winsock's sun_path
/// is 108 bytes with its NUL).
pub const SOCKET_PATH_MOST: usize = 107;

/// An AF_UNIX socket path Windows takes: absolute, no longer than
/// SOCKET_PATH_MOST bytes.
pub fn socket_path_fits(what: &str, path: &str) -> Result<(), String> {
    if !Path::new(path).is_absolute() {
        return Err(format!("{what} is not a full path: {path}"));
    }
    if path.len() > SOCKET_PATH_MOST {
        return Err(format!("{what} is {} bytes, over the {SOCKET_PATH_MOST} an AF_UNIX socket path may have on Windows: {path}", path.len()));
    }
    Ok(())
}

/// Where the network process listens for the VMM, as `boot`'s `network` says:
/// at its `socket`, else beside its log.
pub fn network_socket(net: &Value) -> Result<String, String> {
    let socket = match said(net, "socket")? {
        Some(socket) => socket.to_owned(),
        None => {
            let beside = Path::new(text(net, "log")?).parent().ok_or("the network log has no folder")?.join("net.sock");
            beside.to_str().ok_or("the network socket's path is not UTF-8")?.to_owned()
        }
    };
    socket_path_fits("the network socket", &socket)?;
    Ok(socket)
}

/// The egress proxy's socket, where `boot`'s `network` names one: else
/// pill-vm-net looks for it beside its log.
pub fn egress_socket(net: &Value) -> Result<Option<&str>, String> {
    let socket = said(net, "egress_socket")?;
    if let Some(socket) = socket {
        socket_path_fits("the egress socket", socket)?;
    }
    Ok(socket)
}

/// The path `key` names, if it is there: one that is there and is no path is
/// never taken for none, which would have the socket looked for elsewhere.
fn said<'a>(net: &'a Value, key: &str) -> Result<Option<&'a str>, String> {
    match net.get(key) {
        None => Ok(None),
        Some(_) => text(net, key).map(Some),
    }
}

/// The arguments pill-vm-net.exe is started with (`--unix-stream`: Windows
/// has no datagram socketpair). It watches its parent itself.
pub fn net_args(socket: &str, egress: Option<&str>, mac: &str, lan: bool, tailnet: bool, log: &str) -> Vec<String> {
    let mut args = vec!["--unix-stream".to_owned(), socket.to_owned(), "--mac".to_owned(), mac.to_owned(), format!("--lan={lan}"), format!("--tailnet={tailnet}"), "--log".to_owned(), log.to_owned()];
    if let Some(egress) = egress {
        args.extend(["--egress-socket".to_owned(), egress.to_owned()]);
    }
    args
}

#[cfg(test)]
mod tests {
    use super::super::reach;
    use super::*;
    use serde_json::json;
    use std::path::PathBuf;

    /// A full path on the system the test runs on.
    fn full(parts: &str) -> String {
        if cfg!(windows) { format!(r"C:\{}", parts.replace('/', "\\")) } else { format!("/{parts}") }
    }

    #[test]
    fn the_network_process_is_told_of_the_egress_socket_only_where_one_is_named() {
        let args = net_args(r"C:\vm\net.sock", None, "02:00:00:00:00:01", true, false, r"C:\vm\net.log");
        assert_eq!(args, ["--unix-stream", r"C:\vm\net.sock", "--mac", "02:00:00:00:00:01", "--lan=true", "--tailnet=false", "--log", r"C:\vm\net.log"]);
        let named = net_args(r"C:\s\n\vm-1\n.s", Some(r"C:\s\e\vm-1\p.s"), "02:00:00:00:00:01", true, false, r"C:\vm\net.log");
        assert_eq!(named[..2], ["--unix-stream", r"C:\s\n\vm-1\n.s"]);
        assert_eq!(named[2..8], args[2..]);
        assert_eq!(named[8..], ["--egress-socket", r"C:\s\e\vm-1\p.s"]);
    }

    #[test]
    fn a_socket_is_where_it_is_named_else_beside_the_log() {
        let log = full("vm/net.log");
        let beside = Path::new(&log).with_file_name("net.sock").to_str().unwrap().to_owned();
        let net = json!({ "log": log });
        assert_eq!((network_socket(&net), egress_socket(&net)), (Ok(beside), Ok(None)));
        let net = json!({ "log": log, "socket": full("s/n/vm-1/n.s"), "egress_socket": full("s/e/vm-1/p.s") });
        assert_eq!((network_socket(&net), egress_socket(&net)), (Ok(full("s/n/vm-1/n.s")), Ok(Some(full("s/e/vm-1/p.s").as_str()))));
    }

    #[test]
    fn a_socket_named_that_windows_would_not_take_is_refused_and_never_looked_for_elsewhere() {
        let long = full(&"a".repeat(SOCKET_PATH_MOST));
        for (bad, why) in [(json!(long), "over the 107"), (json!("n/n.s"), "not a full path"), (json!(""), ""), (json!(1), ""), (json!(null), "")] {
            let net = json!({ "log": full("vm/net.log"), "socket": bad, "egress_socket": bad });
            assert!(network_socket(&net).unwrap_err().contains(why), "{bad}");
            assert!(egress_socket(&net).unwrap_err().contains(why), "{bad}");
        }
        let deep = json!({ "log": full(&format!("{}/net.log", "a".repeat(SOCKET_PATH_MOST))) });
        assert!(network_socket(&deep).unwrap_err().contains("over the 107"));
    }

    /// The confined VMM is let at its guest socket's folder and the VM's own;
    /// of the other sockets' it is let at none, nor at one that holds them. (The
    /// supervisor adds the network's socket itself, that one file.)
    #[test]
    fn the_vmm_is_let_at_no_other_sockets_folder() {
        let sock = |rest: &str| PathBuf::from(full("L/Pill/s/0123456789ab")).join(rest);
        let (guest, net, egress) = (sock("g").join("vm-1").join("g.s"), sock("n").join("vm-1").join("n.s"), sock("e").join("vm-1").join("p.s"));
        let instance = PathBuf::from(full("data/vm/instances/vm-1"));
        let params = json!({
            "kernel": full("image/vmlinux"), "rootfs": full("image/rootfs.img"), "overlay": instance.join("overlay.img"),
            "exec_socket": guest, "console_log": instance.join("console.log"),
            "shares": [{ "tag": "work0", "path": full("work"), "read_only": false }],
            "network": { "program": full("pill-vm-net"), "mac": "02:00:00:00:00:01", "log": instance.join("net.log"), "socket": net, "egress_socket": egress },
        });
        let reach = reach(&params);
        assert_eq!(reach.write_dirs, [guest.parent().unwrap().to_owned(), instance.clone(), full("work").into()]);
        assert!(reach.sockets.is_empty() && reach.read_dirs.is_empty());
        let all: Vec<&PathBuf> = [&reach.read_files, &reach.write_files, &reach.read_dirs, &reach.write_dirs].into_iter().flatten().collect();
        for other in [&net, &egress, &egress.with_file_name("proxy.lock"), &sock("x.s"), &sock("g").join("vm-2").join("g.s")] {
            assert!(!all.iter().any(|path| other.starts_with(path)), "{} is let at", other.display());
        }
    }
}
