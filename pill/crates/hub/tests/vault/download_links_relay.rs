//! Download links through the pill.link relay, end to end: a relay in the
//! process (`vendor/pill-link`), a hub connection that dialed with
//! `?downloads=1` and answers each download request with the hub's links
//! ([`pill_hub::file_downloads::serve_download`]), and plain HTTP to the
//! relay's `/d/{hub_id}/{token}/{filename}` as `curl -O` would ask. A
//! one-shot link is looked at for free and downloaded once; a file of
//! several MiB streams whole in pieces, kept or on a machine; two racing
//! on a one-shot link get one file; a link of two downloads takes ranges;
//! a wrong name, a link run out and a cleared store are not found, and a
//! clear cuts off a download under way; nothing is ever served as a type
//! a browser would run.

use std::future::Future;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use pill_hub::file_downloads::{serve_download, DownloadSource, DownloadSpec, FileDownloads, Minted, NODE_PIECE};
use pill_hub::file_stream::PieceReader;
use pill_link_client::{HubConnection, HubIdentity, HubOptions};
use pill_link_server::{Config, Rate, RunningRelay};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::Notify;

const SEED: [u8; 32] = [9; 32];

async fn relay() -> RunningRelay {
    let config = Config {
        listen: "127.0.0.1:0".parse().unwrap(),
        ping_interval: Duration::from_secs(1),
        shutdown_grace: Duration::from_secs(2),
        rate_tunnel: Rate::UNLIMITED,
        rate_hub_connect: Rate::UNLIMITED,
        rate_hub_takeover: Rate::UNLIMITED,
        rate_status: Rate::UNLIMITED,
        rate_stream_open: Rate::UNLIMITED,
        rate_card: Rate::UNLIMITED,
        ..Config::default()
    };
    RunningRelay::start(config).await.expect("the relay starts")
}

fn scratch() -> PathBuf {
    let mut bytes = [0u8; 8];
    getrandom::fill(&mut bytes).unwrap();
    let dir = std::env::temp_dir().join(format!("pill-download-links-{}-{}", std::process::id(), u64::from_le_bytes(bytes)));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// The hub's links, and a connection to `relay` answering every download
/// request with them, as the hub's relay session does. The links and the
/// hub's id.
async fn hub(relay: &RunningRelay) -> (Arc<FileDownloads>, String) {
    let identity = Arc::new(HubIdentity::from_secret_bytes(&SEED));
    let hub_id = identity.hub_id().to_string();
    let downloads = FileDownloads::new();
    let mut connection = HubConnection::connect_with(&relay.url(), identity, HubOptions { downloads: true, ..HubOptions::default() }).await.expect("the hub connects");
    let answering = downloads.clone();
    tokio::spawn(async move {
        while let Some(request) = connection.accept_card().await {
            assert!(request.head.is_download(), "only downloads come to a hub that took no cards");
            tokio::spawn(serve_download(answering.clone(), request));
        }
    });
    (downloads, hub_id)
}

fn bytes(n: usize) -> Vec<u8> {
    (0..n).map(|i| (i.wrapping_mul(31).wrapping_add(i / 997) % 251) as u8).collect()
}

/// A file on a "machine" held in memory, read in pieces of at most `most`
/// bytes; the largest piece asked and how many were asked, kept. With
/// `hold`, every piece after the first waits for it.
struct Machine {
    bytes: Vec<u8>,
    most: u64,
    largest: AtomicU64,
    asked: AtomicUsize,
    hold: Option<Arc<Notify>>,
}

impl Machine {
    fn new(bytes: Vec<u8>) -> Arc<Machine> {
        Arc::new(Machine { bytes, most: NODE_PIECE, largest: AtomicU64::new(0), asked: AtomicUsize::new(0), hold: None })
    }
}

impl PieceReader for Machine {
    fn piece(&self, offset: u64, length: u64) -> Pin<Box<dyn Future<Output = Result<Vec<u8>, String>> + Send + '_>> {
        self.largest.fetch_max(length, Ordering::SeqCst);
        let asked = self.asked.fetch_add(1, Ordering::SeqCst);
        Box::pin(async move {
            if let (Some(hold), true) = (&self.hold, asked > 0) {
                hold.notified().await;
            }
            let from = (offset as usize).min(self.bytes.len());
            let to = (offset + length.min(self.most)).min(self.bytes.len() as u64) as usize;
            Ok(self.bytes[from..to].to_vec())
        })
    }
}

fn spec(source: DownloadSource, size: u64, media_type: &str, filename: &str, uses: u32) -> DownloadSpec {
    DownloadSpec { source, size, media_type: media_type.into(), filename: filename.into(), etag: None, ttl: Duration::from_secs(300), max_downloads: uses }
}

/// A file kept in an uploads folder, as the hub keeps one.
fn kept(dir: &std::path::Path, name: &str, contents: &[u8]) -> DownloadSource {
    let uploads = dir.join("uploads");
    std::fs::create_dir_all(&uploads).unwrap();
    let path = uploads.join(name);
    std::fs::write(&path, contents).unwrap();
    DownloadSource::Kept { uploads, path }
}

fn link(hub_id: &str, minted: &Minted) -> String {
    format!("/d/{hub_id}/{}/{}", minted.token, minted.url_filename)
}

/// What came back from one HTTP exchange: header names in lower case, the
/// body as it came (de-chunked when chunked).
struct Answer {
    status: u16,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

impl Answer {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str())
    }

    fn text(&self) -> String {
        String::from_utf8_lossy(&self.body).into_owned()
    }
}

fn request(addr: SocketAddr, method: &str, path: &str, headers: &[(&str, &str)]) -> String {
    let mut request = format!("{method} {path} HTTP/1.1\r\nHost: {addr}\r\nConnection: close\r\n");
    for (name, value) in headers {
        request.push_str(&format!("{name}: {value}\r\n"));
    }
    request.push_str("\r\n");
    request
}

fn parse(raw: &[u8], method: &str) -> Answer {
    let at = raw.windows(4).position(|w| w == b"\r\n\r\n").expect("a head");
    let head = String::from_utf8_lossy(&raw[..at]).into_owned();
    let mut lines = head.split("\r\n");
    let status = lines.next().and_then(|l| l.split(' ').nth(1)).and_then(|s| s.parse().ok()).unwrap_or(0);
    let headers: Vec<(String, String)> = lines.filter_map(|l| l.split_once(':')).map(|(k, v)| (k.trim().to_ascii_lowercase(), v.trim().to_owned())).collect();
    let mut body = raw[at + 4..].to_vec();
    let chunked = headers.iter().any(|(k, v)| k == "transfer-encoding" && v.eq_ignore_ascii_case("chunked"));
    if chunked && method != "HEAD" {
        let mut out = Vec::new();
        let mut rest = body.as_slice();
        while let Some(line) = rest.windows(2).position(|w| w == b"\r\n") {
            let Ok(size) = usize::from_str_radix(std::str::from_utf8(&rest[..line]).unwrap_or("").trim(), 16) else { break };
            if size == 0 || rest.len() < line + 2 + size {
                out.extend_from_slice(&rest[(line + 2).min(rest.len())..]);
                break;
            }
            out.extend_from_slice(&rest[line + 2..line + 2 + size]);
            rest = &rest[(line + 2 + size + 2).min(rest.len())..];
        }
        body = out;
    }
    Answer { status, headers, body }
}

/// One HTTP/1.1 exchange with the relay.
async fn http(addr: SocketAddr, method: &str, path: &str, headers: &[(&str, &str)]) -> Answer {
    let mut stream = TcpStream::connect(addr).await.unwrap();
    stream.write_all(request(addr, method, path, headers).as_bytes()).await.unwrap();
    let mut raw = Vec::new();
    tokio::time::timeout(Duration::from_secs(30), stream.read_to_end(&mut raw)).await.expect("the relay answers in time").unwrap();
    parse(&raw, method)
}

/// A `HEAD` once the relay passes download requests to the hub (its first
/// moments may still answer that the hub is offline).
async fn head_when_up(addr: SocketAddr, path: &str) -> Answer {
    for _ in 0..100 {
        let answer = http(addr, "HEAD", path, &[]).await;
        if answer.status != 503 {
            return answer;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("the relay never passed {path} on to the hub");
}

/// The headers every download answer carries, the relay's.
fn assert_locked_down(answer: &Answer) {
    let csp = answer.header("content-security-policy").unwrap_or_default();
    assert!(csp.starts_with("sandbox") && csp.contains("default-src 'none'"), "{csp}");
    assert_eq!(answer.header("x-content-type-options"), Some("nosniff"));
    assert_eq!(answer.header("cache-control"), Some("private, no-store"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_one_shot_kept_file_is_looked_at_for_free_then_downloaded_once() {
    let relay = relay().await;
    let dir = scratch();
    let (downloads, hub_id) = hub(&relay).await;
    let addr = relay.addr();
    // Past two and a half MiB: many 64 KiB reads, many relay frames.
    let contents = bytes(2_700_000);
    let minted = downloads.mint(spec(kept(&dir, "kept-app.zip", &contents), contents.len() as u64, "application/zip", "app.zip", 1)).unwrap();
    assert_eq!(minted.url_filename, "app.zip");
    let path = link(&hub_id, &minted);

    for _ in 0..2 {
        let head = head_when_up(addr, &path).await;
        assert_eq!(head.status, 200, "{}", head.text());
        assert_eq!(head.header("content-length"), Some("2700000"));
        assert_eq!(head.header("accept-ranges"), Some("none"));
        assert_eq!(head.header("content-type"), Some("application/zip"));
        assert!(head.header("content-disposition").unwrap_or_default().starts_with("attachment; filename=\"app.zip\""), "{:?}", head.header("content-disposition"));
        assert!(head.body.is_empty());
        assert_locked_down(&head);
    }
    let got = http(addr, "GET", &path, &[]).await;
    assert_eq!(got.status, 200, "{}", got.text());
    assert_eq!(got.body.len(), contents.len());
    assert!(got.body == contents, "the bytes, whole and in order");
    assert_locked_down(&got);

    let again = http(addr, "GET", &path, &[]).await;
    assert_eq!(again.status, 404, "spent");
    assert_eq!(http(addr, "HEAD", &path, &[]).await.status, 404, "spent, to a look too");
    assert!(downloads.is_empty(), "a spent link is let go");
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_file_on_a_machine_streams_whole_in_pieces_of_a_mib() {
    let relay = relay().await;
    let (downloads, hub_id) = hub(&relay).await;
    let addr = relay.addr();
    let contents = bytes(3 * (1 << 20) + 12_345);
    let machine = Machine::new(contents.clone());
    let minted = downloads.mint(spec(DownloadSource::Pieces(machine.clone()), contents.len() as u64, "video/mp4", "clip.mp4", 1)).unwrap();
    let path = link(&hub_id, &minted);
    assert_eq!(head_when_up(addr, &path).await.status, 200);
    let got = http(addr, "GET", &path, &[]).await;
    assert_eq!(got.status, 200, "{}", got.text());
    assert_eq!(got.header("content-type"), Some("video/mp4"));
    assert!(got.body == contents, "the bytes, whole and in order: {} of {}", got.body.len(), contents.len());
    // Never more than a piece at a time asked of the machine, and as many
    // pieces as the file takes.
    assert!(machine.largest.load(Ordering::SeqCst) <= NODE_PIECE);
    assert!(machine.asked.load(Ordering::SeqCst) >= 4, "{}", machine.asked.load(Ordering::SeqCst));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn two_racing_on_a_one_shot_link_get_one_file() {
    let relay = relay().await;
    let (downloads, hub_id) = hub(&relay).await;
    let addr = relay.addr();
    let contents = bytes(1_500_000);
    let minted = downloads.mint(spec(DownloadSource::Pieces(Machine::new(contents.clone())), contents.len() as u64, "application/zip", "app.zip", 1)).unwrap();
    let path = link(&hub_id, &minted);
    assert_eq!(head_when_up(addr, &path).await.status, 200);
    let (a, b) = tokio::join!(http(addr, "GET", &path, &[]), http(addr, "GET", &path, &[]));
    let mut statuses = [a.status, b.status];
    statuses.sort_unstable();
    assert_eq!(statuses, [200, 404], "one file, one not found");
    let whole = if a.status == 200 { a } else { b };
    assert!(whole.body == contents);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_link_of_two_downloads_takes_ranges() {
    let relay = relay().await;
    let dir = scratch();
    let (downloads, hub_id) = hub(&relay).await;
    let addr = relay.addr();
    let contents = bytes(100_000);
    let mut ranged = spec(kept(&dir, "kept-two.bin", &contents), contents.len() as u64, "application/octet-stream", "two.bin", 2);
    ranged.etag = Some("\"sha256:abc\"".into());
    let minted = downloads.mint(ranged).unwrap();
    let path = link(&hub_id, &minted);
    let head = head_when_up(addr, &path).await;
    assert_eq!(head.header("accept-ranges"), Some("bytes"));
    assert_eq!(head.header("etag"), Some("\"sha256:abc\""));

    let part = http(addr, "GET", &path, &[("Range", "bytes=10-19")]).await;
    assert_eq!(part.status, 206, "{}", part.text());
    assert_eq!(part.header("content-range"), Some("bytes 10-19/100000"));
    assert_eq!(part.body, contents[10..20]);
    // A range none of the file is in spends nothing.
    let none = http(addr, "GET", &path, &[("Range", "bytes=200000-")]).await;
    assert_eq!(none.status, 416);
    assert_eq!(none.header("content-range"), Some("bytes */100000"));
    // Several ranges: the whole file, never multipart.
    let whole = http(addr, "GET", &path, &[("Range", "bytes=0-1,5-6")]).await;
    assert_eq!(whole.status, 200);
    assert!(whole.body == contents);
    assert_eq!(http(addr, "GET", &path, &[]).await.status, 404, "two downloads, spent");
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn only_the_granted_name_is_served_and_the_hub_names_it() {
    let relay = relay().await;
    let dir = scratch();
    let (downloads, hub_id) = hub(&relay).await;
    let addr = relay.addr();
    let contents = bytes(4_096);
    let minted = downloads.mint(spec(kept(&dir, "kept-named.ipa", &contents), contents.len() as u64, "application/octet-stream", "Pill Build@2x.ipa", 1)).unwrap();
    assert_eq!(minted.url_filename, "Pill%20Build%402x.ipa");
    let right = link(&hub_id, &minted);
    assert_eq!(head_when_up(addr, &right).await.status, 200);
    // Another name is not found, and spends nothing.
    let wrong = format!("/d/{hub_id}/{}/evil.html", minted.token);
    assert_eq!(http(addr, "GET", &wrong, &[]).await.status, 404);
    // The same name written otherwise is the same file, named as the hub
    // granted it, never as the URL wrote it.
    let encoded = format!("/d/{hub_id}/{}/Pill%20Buil%64%402x.ipa", minted.token);
    let got = http(addr, "GET", &encoded, &[]).await;
    assert_eq!(got.status, 200, "{}", got.text());
    let disposition = got.header("content-disposition").unwrap_or_default();
    assert!(disposition.starts_with("attachment;") && disposition.contains("filename*=UTF-8''Pill%20Build%402x.ipa"), "{disposition}");
    assert!(got.body == contents);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_link_runs_out_is_cleared_and_an_empty_file_is_served() {
    let relay = relay().await;
    let dir = scratch();
    let (downloads, hub_id) = hub(&relay).await;
    let addr = relay.addr();

    // An empty file: whole, at once.
    let empty = downloads.mint(spec(kept(&dir, "kept-empty.txt", b""), 0, "text/plain; charset=utf-8", "empty.txt", 1)).unwrap();
    let path = link(&hub_id, &empty);
    let head = head_when_up(addr, &path).await;
    assert_eq!((head.status, head.header("content-length")), (200, Some("0")));
    let got = http(addr, "GET", &path, &[]).await;
    assert_eq!((got.status, got.header("content-length"), got.body.len()), (200, Some("0"), 0));

    // Its time over: not found.
    let mut short = spec(kept(&dir, "kept-short.bin", b"abc"), 3, "application/octet-stream", "short.bin", 1);
    short.ttl = Duration::from_millis(300);
    let short = downloads.mint(short).unwrap();
    tokio::time::sleep(Duration::from_millis(600)).await;
    assert_eq!(http(addr, "GET", &link(&hub_id, &short), &[]).await.status, 404);

    // Cleared: an idle link is gone.
    let idle = downloads.mint(spec(kept(&dir, "kept-idle.bin", b"abc"), 3, "application/octet-stream", "idle.bin", 1)).unwrap();
    downloads.clear();
    assert_eq!(http(addr, "GET", &link(&hub_id, &idle), &[]).await.status, 404);

    // And a download under way is cut off where it is.
    let contents = bytes(3 * (1 << 20));
    let hold = Arc::new(Notify::new());
    let machine = Arc::new(Machine { bytes: contents.clone(), most: NODE_PIECE, largest: AtomicU64::new(0), asked: AtomicUsize::new(0), hold: Some(hold.clone()) });
    let busy = downloads.mint(spec(DownloadSource::Pieces(machine), contents.len() as u64, "application/octet-stream", "busy.bin", 1)).unwrap();
    let mut stream = TcpStream::connect(addr).await.unwrap();
    stream.write_all(request(addr, "GET", &link(&hub_id, &busy), &[]).as_bytes()).await.unwrap();
    let mut raw = Vec::new();
    let mut buf = vec![0u8; 64 * 1024];
    // The head and some of the first piece come; the second never does.
    while !raw.windows(4).any(|w| w == b"\r\n\r\n") || raw.len() < 64 * 1024 {
        let n = tokio::time::timeout(Duration::from_secs(20), stream.read(&mut buf)).await.expect("the download starts").unwrap();
        assert!(n > 0, "the download ended before it started");
        raw.extend_from_slice(&buf[..n]);
    }
    downloads.clear();
    tokio::time::timeout(Duration::from_secs(20), stream.read_to_end(&mut raw)).await.expect("the cut-off download ends").ok();
    let cut = parse(&raw, "GET");
    assert_eq!(cut.status, 200);
    assert_eq!(cut.header("content-length"), Some(contents.len().to_string().as_str()));
    assert!(cut.body.len() < contents.len(), "cut off, never whole: {} of {}", cut.body.len(), contents.len());
    hold.notify_waiters();
    assert!(downloads.is_empty());
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_file_a_browser_would_run_is_only_ever_saved() {
    let relay = relay().await;
    let dir = scratch();
    let (downloads, hub_id) = hub(&relay).await;
    let addr = relay.addr();
    let mut first = true;
    for (name, media_type) in [("page.html", "text/html; charset=utf-8"), ("logo.svg", "image/svg+xml"), ("app.js", "text/javascript"), ("data.bin", "text/html")] {
        let minted = downloads.mint(spec(kept(&dir, &format!("kept-{name}"), b"<script>alert(1)</script>"), 25, media_type, name, 1)).unwrap();
        assert_eq!(minted.content_type, "application/octet-stream", "{name}");
        let path = link(&hub_id, &minted);
        if first {
            head_when_up(addr, &path).await;
            first = false;
        }
        let got = http(addr, "GET", &path, &[]).await;
        assert_eq!(got.status, 200, "{name}: {}", got.text());
        assert_eq!(got.header("content-type"), Some("application/octet-stream"), "{name}");
        assert!(got.header("content-disposition").unwrap_or_default().starts_with("attachment;"), "{name}");
        assert_locked_down(&got);
    }
    let _ = std::fs::remove_dir_all(&dir);
}
