//! Liveness, answered off the data path.
//!
//! Whether the gateway is alive is asked by something with a deadline of
//! its own, and the answer is worth most when the workers are in trouble.
//! So it is not a request like the others. It has its own address, its own
//! plain thread, and reads only counters: it never enters a worker's loop,
//! never takes an account, and answers in the same time whatever the
//! workers are doing.
//!
//! It checks a token like every other address: the secret named in the
//! configuration, sent as `authorization: Bearer`.

use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;

use crate::hub::Secret;
use crate::server::Core;

/// How long a liveness caller has to send its request, and to take the
/// answer.
const IO: Duration = Duration::from_millis(500);

pub(crate) fn serve(core: Arc<Core>, listener: TcpListener, token: Secret) {
    for stream in listener.incoming() {
        if core.stopping.load(Ordering::Relaxed) {
            return;
        }
        let Ok(stream) = stream else { continue };
        answer(&core, stream, &token);
    }
}

fn answer(core: &Core, mut stream: TcpStream, token: &Secret) {
    let _ = stream.set_read_timeout(Some(IO));
    let _ = stream.set_write_timeout(Some(IO));
    let mut head = Vec::with_capacity(512);
    let mut buf = [0u8; 512];
    while !head.windows(4).any(|w| w == b"\r\n\r\n") && head.len() < 4096 {
        match stream.read(&mut buf) {
            Ok(0) | Err(_) => break,
            Ok(n) => head.extend_from_slice(&buf[..n]),
        }
    }
    let head = String::from_utf8_lossy(&head);
    let mut lines = head.split("\r\n");
    let mut first = lines.next().unwrap_or_default().split(' ');
    let (method, path) = (
        first.next().unwrap_or_default(),
        first.next().unwrap_or_default(),
    );
    let sent = lines
        .filter_map(|line| line.split_once(':'))
        .find(|(name, _)| name.trim().eq_ignore_ascii_case("authorization"))
        .and_then(|(_, value)| value.trim().split_once(' '))
        .filter(|(scheme, _)| scheme.eq_ignore_ascii_case("bearer"))
        .map(|(_, token)| token.trim());

    let (status, body) = if !sent.is_some_and(|sent| same(sent, token.expose())) {
        (
            "401 Unauthorized",
            r#"{"ok":false,"error":"pill.dev gateway: no token, or not the liveness token"}"#
                .to_string(),
        )
    } else if method != "GET" || path != "/live" {
        (
            "404 Not Found",
            r#"{"ok":false,"error":"pill.dev gateway: this address answers GET /live only"}"#
                .to_string(),
        )
    } else {
        let ok = core.watch.all_beating();
        // The allocator is asked here, on this thread, and nowhere else.
        let mut snapshot = core.snapshot();
        snapshot.memory = crate::heap::memory();
        let body = serde_json::to_string(&snapshot).unwrap_or_else(|_| "{}".into());
        (
            if ok {
                "200 OK"
            } else {
                "503 Service Unavailable"
            },
            body,
        )
    };
    let _ = write!(
        stream,
        "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.flush();
}

/// Compares two tokens in a time that does not depend on where they differ.
fn same(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    let mut differ = a.len() ^ b.len();
    for i in 0..a.len().max(b.len()) {
        let x = a.get(i).copied().unwrap_or(0);
        let y = b.get(i).copied().unwrap_or(0);
        differ |= (x ^ y) as usize;
    }
    differ == 0
}

#[cfg(test)]
mod tests {
    use super::same;

    #[test]
    fn tokens_are_compared_whole() {
        assert!(same("abc", "abc"));
        assert!(!same("abc", "abd"));
        assert!(!same("abc", "abcd"));
        assert!(!same("", "a"));
        assert!(same("", ""));
    }
}
