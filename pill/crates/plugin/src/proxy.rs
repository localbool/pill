//! The only way out a plugin is given: an HTTP proxy on the host's own
//! loopback that lets it reach the hosts its approved permissions name and
//! refuses every other, saying which it tried.
//!
//! A plugin's environment carries `HTTPS_PROXY`, `HTTP_PROXY` and
//! `ALL_PROXY` set to it (and `NODE_USE_ENV_PROXY=1`, for Node's own
//! fetch). It takes `CONNECT host:port` for TLS and absolute-URI requests
//! for plain HTTP. What a refused attempt was is kept, for the channel's
//! health and for the conformance test.

use std::net::SocketAddr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::task::JoinHandle;

use crate::manifest::Permissions;

/// The longest request head read.
const HEAD_MOST: usize = 16 << 10;

/// What was refused: each host once, and how many times in all.
#[derive(Default)]
struct Refusals {
    hosts: Mutex<Vec<String>>,
    times: AtomicU64,
}

impl Refusals {
    fn keep(&self, host: &str) {
        let mut hosts = self.hosts.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        if !hosts.iter().any(|kept| kept == host) {
            hosts.push(host.to_owned());
        }
        self.times.fetch_add(1, Ordering::Release);
    }
}

pub struct Proxy {
    pub addr: SocketAddr,
    refused: Arc<Refusals>,
    task: JoinHandle<()>,
}

impl Drop for Proxy {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl Proxy {
    pub async fn start(allowed: Permissions) -> Result<Proxy, String> {
        let listener = TcpListener::bind("127.0.0.1:0").await.map_err(|err| format!("the proxy: {err}"))?;
        let addr = listener.local_addr().map_err(|err| err.to_string())?;
        let refused: Arc<Refusals> = Arc::default();
        let (kept, allowed) = (refused.clone(), Arc::new(allowed));
        let task = tokio::spawn(async move {
            loop {
                let Ok((stream, _)) = listener.accept().await else { return };
                let (kept, allowed) = (kept.clone(), allowed.clone());
                tokio::spawn(async move {
                    serve(stream, &allowed, &kept).await;
                });
            }
        });
        Ok(Proxy { addr, refused, task })
    }

    /// The environment a plugin is given to use it.
    pub fn env(&self) -> Vec<(String, String)> {
        let url = format!("http://{}", self.addr);
        ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"]
            .into_iter()
            .map(|key| (key.to_owned(), url.clone()))
            .chain([("NO_PROXY".to_owned(), String::new()), ("NODE_USE_ENV_PROXY".to_owned(), "1".to_owned())])
            .collect()
    }

    /// The hosts it tried and was refused, each once.
    pub fn refused(&self) -> Vec<String> {
        self.refused.hosts.lock().unwrap_or_else(std::sync::PoisonError::into_inner).clone()
    }

    /// How many times it was refused, a host tried again counted again:
    /// whether one was refused between two looks.
    pub fn refusals(&self) -> u64 {
        self.refused.times.load(Ordering::Acquire)
    }
}

/// One connection through the proxy. A host it is refused is kept in
/// `refused` before the 403 is written: a plugin that answers the moment it
/// reads the 403 never answers ahead of it. `None` is a connection cut short.
async fn serve(mut client: TcpStream, allowed: &Permissions, refused: &Refusals) -> Option<()> {
    let mut head = Vec::new();
    let mut buf = [0u8; 4096];
    let end = loop {
        let n = client.read(&mut buf).await.ok()?;
        if n == 0 {
            return None;
        }
        head.extend_from_slice(&buf[..n]);
        if let Some(at) = head.windows(4).position(|window| window == b"\r\n\r\n") {
            break at + 4;
        }
        if head.len() > HEAD_MOST {
            return None;
        }
    };
    let text = String::from_utf8_lossy(&head[..end]).into_owned();
    let first = text.lines().next().unwrap_or_default();
    let mut words = first.split_whitespace();
    let (method, target) = (words.next().unwrap_or_default().to_owned(), words.next().unwrap_or_default().to_owned());
    let (host, port, rewritten) = if method.eq_ignore_ascii_case("CONNECT") {
        let (host, port) = split_host_port(&target, 443)?;
        (host, port, None)
    } else {
        let rest = target.strip_prefix("http://")?;
        let (authority, path) = match rest.find('/') {
            Some(at) => (&rest[..at], &rest[at..]),
            None => (rest, "/"),
        };
        let (host, port) = split_host_port(authority, 80)?;
        let version = first.rsplit(' ').next().unwrap_or("HTTP/1.1");
        let mut again = format!("{method} {path} {version}\r\n");
        again.push_str(&text[first.len() + 2..]);
        (host, port, Some(again))
    };
    if !allowed.allows(&host) {
        refused.keep(&host);
        let said = format!("{host} is not among the hosts this plugin may reach");
        let _ = client.write_all(format!("HTTP/1.1 403 Forbidden\r\ncontent-type: text/plain\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{said}", said.len()).as_bytes()).await;
        return Some(());
    }
    let Ok(mut upstream) = TcpStream::connect((host.as_str(), port)).await else {
        let _ = client.write_all(b"HTTP/1.1 502 Bad Gateway\r\ncontent-length: 0\r\nconnection: close\r\n\r\n").await;
        return None;
    };
    match rewritten {
        None => {
            if client.write_all(b"HTTP/1.1 200 Connection established\r\n\r\n").await.is_err() {
                return None;
            }
        }
        Some(head_again) => {
            if upstream.write_all(head_again.as_bytes()).await.is_err() {
                return None;
            }
        }
    }
    // Whatever came after the head goes on as it is.
    if head.len() > end && upstream.write_all(&head[end..]).await.is_err() {
        return None;
    }
    let _ = tokio::io::copy_bidirectional(&mut client, &mut upstream).await;
    Some(())
}

fn split_host_port(authority: &str, default: u16) -> Option<(String, u16)> {
    let authority = authority.rsplit_once('@').map_or(authority, |(_, after)| after);
    if let Some(rest) = authority.strip_prefix('[') {
        let (host, after) = rest.split_once(']')?;
        let port = after.strip_prefix(':').map_or(Some(default), |port| port.parse().ok())?;
        return Some((host.to_owned(), port));
    }
    match authority.rsplit_once(':') {
        Some((host, port)) => Some((host.to_owned(), port.parse().ok()?)),
        None => Some((authority.to_owned(), default)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hosts_and_ports_are_read_from_either_form() {
        assert_eq!(split_host_port("api.example.com:443", 80), Some(("api.example.com".into(), 443)));
        assert_eq!(split_host_port("api.example.com", 80), Some(("api.example.com".into(), 80)));
        assert_eq!(split_host_port("[::1]:8080", 80), Some(("::1".into(), 8080)));
        assert_eq!(split_host_port("someone@api.example.com", 80), Some(("api.example.com".into(), 80)));
    }

    #[tokio::test]
    async fn a_refused_host_is_kept_before_its_403_is_read() {
        let proxy = Proxy::start(Permissions::default()).await.unwrap();
        for n in 1..=50_u64 {
            let mut plugin = TcpStream::connect(proxy.addr).await.unwrap();
            plugin.write_all(b"GET http://blocked.example:81/me HTTP/1.1\r\n\r\n").await.unwrap();
            let mut first = [0u8; 12];
            plugin.read_exact(&mut first).await.unwrap();
            assert_eq!(&first, b"HTTP/1.1 403");
            // Each host once, each refusal counted.
            assert_eq!((proxy.refused(), proxy.refusals()), (vec!["blocked.example".to_owned()], n));
        }
    }
}
