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
//!
//! A file on a machine is read a piece ahead of what is sent, never more; a
//! piece that fails mid-download is asked for once more, and only that; and
//! a download cut off is said on the hub's log with nothing that names it.

use std::future::Future;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use pill_hub::file_downloads::{serve_download, DownloadSource, DownloadSpec, FileDownloads, Minted, NODE_PIECE};
use pill_hub::file_stream::PieceReader;
use pill_hub::files::{FILE_CHANGED, MACHINE_DID_NOT_ANSWER, MACHINE_WENT_AWAY};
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
    hub_with(relay, HubOptions::default()).await
}

/// [`hub`], its connection made with `options`.
async fn hub_with(relay: &RunningRelay, options: HubOptions) -> (Arc<FileDownloads>, String) {
    let identity = Arc::new(HubIdentity::from_secret_bytes(&SEED));
    let hub_id = identity.hub_id().to_string();
    let downloads = FileDownloads::new();
    let mut connection = HubConnection::connect_with(&relay.url(), identity, HubOptions { downloads: true, ..options }).await.expect("the hub connects");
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
    assert_eq!(answer.header("cache-control"), Some("private, no-store, no-transform"));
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

/// What a [`Scripted`] machine does with one piece asked of it.
#[derive(Clone, Copy)]
enum Does {
    Gives,
    /// Fails in the machine's own words, which name the file.
    Fails,
    /// Fails in these words, the hub's own.
    Says(&'static str),
    GivesNothing,
    /// Never answers, until it is dropped or [`Scripted::answer`]ed (then it
    /// fails as a machine that did not answer, which is tried again).
    Holds,
}

/// A file on a "machine" that does as told with each piece asked of it, in
/// the order asked (`Gives` past the end of `script`), and keeps what was
/// asked, when, and how many asks are neither answered nor dropped.
struct Scripted {
    bytes: Vec<u8>,
    script: Vec<Does>,
    asked: Mutex<Vec<(u64, u64, Instant)>>,
    waiting: AtomicUsize,
    answer: Notify,
}

/// One ask neither answered nor dropped yet.
struct Waiting<'a>(&'a AtomicUsize);

impl Drop for Waiting<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

impl Scripted {
    fn new(bytes: Vec<u8>, script: &[Does]) -> Arc<Scripted> {
        Arc::new(Scripted { bytes, script: script.to_vec(), asked: Mutex::default(), waiting: AtomicUsize::new(0), answer: Notify::new() })
    }

    /// The offset and length of each piece asked for, in order.
    fn asked(&self) -> Vec<(u64, u64)> {
        self.asked.lock().unwrap().iter().map(|(offset, length, _)| (*offset, *length)).collect()
    }

    /// Waits until `n` pieces were asked for.
    async fn asked_for(&self, n: usize) {
        for _ in 0..1_000 {
            if self.asked.lock().unwrap().len() >= n {
                return;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        panic!("{n} pieces were never asked for: {:?}", self.asked());
    }

    /// Waits until no ask is left waiting.
    async fn let_go(&self) {
        for _ in 0..1_000 {
            if self.waiting.load(Ordering::SeqCst) == 0 {
                return;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        panic!("a piece is still being read");
    }

    /// Waits until nothing more is asked for: its caller takes no more.
    async fn stalled(&self) {
        let mut last = (0, Instant::now());
        while last.0 == 0 || last.1.elapsed() < Duration::from_millis(700) {
            let now = self.asked.lock().unwrap().len();
            if now != last.0 {
                last = (now, Instant::now());
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }
}

impl PieceReader for Scripted {
    fn piece(&self, offset: u64, length: u64) -> Pin<Box<dyn Future<Output = Result<Vec<u8>, String>> + Send + '_>> {
        let does = {
            let mut asked = self.asked.lock().unwrap();
            asked.push((offset, length, Instant::now()));
            self.script.get(asked.len() - 1).copied().unwrap_or(Does::Gives)
        };
        self.waiting.fetch_add(1, Ordering::SeqCst);
        let waiting = Waiting(&self.waiting);
        Box::pin(async move {
            let _waiting = waiting;
            match does {
                Does::Gives => Ok(self.bytes[offset as usize..(offset + length) as usize].to_vec()),
                Does::Fails => Err(format!("{MACHINE_SAYS} could not be read")),
                Does::Says(why) => Err(why.to_owned()),
                Does::GivesNothing => Ok(Vec::new()),
                Does::Holds => {
                    self.answer.notified().await;
                    Err(MACHINE_DID_NOT_ANSWER.to_owned())
                }
            }
        })
    }
}

/// What a machine's own words hold: a path, never on the hub's log.
const MACHINE_SAYS: &str = "/srv/private/quarterly-secrets.zip";
const MIB: u64 = 1 << 20;

fn on_a_machine(downloads: &FileDownloads, machine: &Arc<Scripted>, uses: u32) -> Minted {
    downloads.mint(spec(DownloadSource::Pieces(machine.clone()), machine.bytes.len() as u64, "application/zip", "quarterly-secrets.zip", uses)).unwrap()
}

/// A `GET` whose caller read its head and nothing more, its line kept.
async fn head_alone(addr: SocketAddr, path: &str) -> TcpStream {
    let mut stream = TcpStream::connect(addr).await.unwrap();
    stream.write_all(request(addr, "GET", path, &[]).as_bytes()).await.unwrap();
    let mut head = Vec::new();
    let mut byte = [0u8; 1];
    while !head.ends_with(b"\r\n\r\n") {
        let n = tokio::time::timeout(Duration::from_secs(20), stream.read(&mut byte)).await.expect("the download starts").unwrap();
        assert!(n > 0, "the download ended before it started");
        head.push(byte[0]);
    }
    assert!(head.starts_with(b"HTTP/1.1 200"), "{}", String::from_utf8_lossy(&head));
    stream
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_piece_with_no_answer_is_asked_for_again_and_the_file_comes_whole() {
    let relay = relay().await;
    let (downloads, hub_id) = hub(&relay).await;
    let contents = bytes(3 * MIB as usize + 12_345);
    // The second piece gets no answer, then (asked again) the last one
    // neither: each has its own second try.
    let machine = Scripted::new(contents.clone(), &[Does::Gives, Does::Says(MACHINE_WENT_AWAY), Does::Gives, Does::Gives, Does::Says(MACHINE_DID_NOT_ANSWER)]);
    let path = link(&hub_id, &on_a_machine(&downloads, &machine, 1));
    assert_eq!(head_when_up(relay.addr(), &path).await.status, 200);
    let got = http(relay.addr(), "GET", &path, &[]).await;
    assert_eq!(got.status, 200, "{}", got.text());
    assert!(got.body == contents, "whole and in order: {} of {}", got.body.len(), contents.len());
    assert_eq!(machine.asked(), [(0, MIB), (MIB, MIB), (MIB, MIB), (2 * MIB, MIB), (3 * MIB, 12_345), (3 * MIB, 12_345)]);
    let at: Vec<Instant> = machine.asked.lock().unwrap().iter().map(|(_, _, at)| *at).collect();
    assert!(at[2] - at[1] >= Duration::from_millis(250), "not at once: {:?}", at[2] - at[1]);
    assert_eq!(http(relay.addr(), "GET", &path, &[]).await.status, 404, "one download, spent");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_piece_unanswered_twice_unreadable_or_empty_cuts_the_download_off() {
    let relay = relay().await;
    let (downloads, hub_id) = hub(&relay).await;
    let contents = bytes(3 * MIB as usize);
    let mut up = false;
    for (script, asked) in [
        (vec![Does::Gives, Does::Says(MACHINE_DID_NOT_ANSWER), Does::Says(MACHINE_WENT_AWAY)], vec![(0, MIB), (MIB, MIB), (MIB, MIB)]),
        (vec![Does::Gives, Does::Says(MACHINE_WENT_AWAY), Does::GivesNothing], vec![(0, MIB), (MIB, MIB), (MIB, MIB)]),
        // The file could not be read (deleted, say) or is not what it was:
        // never asked again, though it would be given then (made again or
        // rewritten in place, it is back at its size).
        (vec![Does::Gives, Does::Fails], vec![(0, MIB), (MIB, MIB)]),
        (vec![Does::Gives, Does::GivesNothing], vec![(0, MIB), (MIB, MIB)]),
        (vec![Does::Gives, Does::Says(FILE_CHANGED)], vec![(0, MIB), (MIB, MIB)]),
        (vec![Does::Gives, Does::Says(MACHINE_DID_NOT_ANSWER), Does::Says(FILE_CHANGED)], vec![(0, MIB), (MIB, MIB), (MIB, MIB)]),
    ] {
        let machine = Scripted::new(contents.clone(), &script);
        let path = link(&hub_id, &on_a_machine(&downloads, &machine, 1));
        if !up {
            assert_eq!(head_when_up(relay.addr(), &path).await.status, 200);
            up = true;
        }
        let mut stream = head_alone(relay.addr(), &path).await;
        let mut body = Vec::new();
        tokio::time::timeout(Duration::from_secs(20), stream.read_to_end(&mut body)).await.expect("the cut-off download ends").ok();
        assert!(body.len() <= MIB as usize && contents.starts_with(&body), "the first piece at most: {}", body.len());
        tokio::time::sleep(Duration::from_millis(600)).await;
        assert_eq!(machine.asked(), asked, "asked no more");
        assert_eq!(http(relay.addr(), "GET", &path, &[]).await.status, 404, "its head went out: spent");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_first_piece_that_fails_is_a_502_asked_for_once_and_spends_nothing() {
    let relay = relay().await;
    let (downloads, hub_id) = hub(&relay).await;
    let contents = bytes(MIB as usize + 5);
    let machine = Scripted::new(contents.clone(), &[Does::Says(MACHINE_DID_NOT_ANSWER), Does::GivesNothing]);
    let path = link(&hub_id, &on_a_machine(&downloads, &machine, 1));
    assert_eq!(head_when_up(relay.addr(), &path).await.status, 200);
    for asked in 1..=2 {
        assert_eq!(http(relay.addr(), "GET", &path, &[]).await.status, 502);
        assert_eq!(machine.asked(), vec![(0, MIB); asked], "no other piece, and no second try");
    }
    assert!(http(relay.addr(), "GET", &path, &[]).await.body == contents);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_range_is_read_in_its_own_pieces_and_never_past_its_end() {
    let relay = relay().await;
    let (downloads, hub_id) = hub(&relay).await;
    let contents = bytes(5 * MIB as usize);
    let machine = Scripted::new(contents.clone(), &[]);
    let path = link(&hub_id, &on_a_machine(&downloads, &machine, 2));
    assert_eq!(head_when_up(relay.addr(), &path).await.status, 200);
    let (start, end) = (500_000u64, 500_000 + 2 * MIB + 7);
    let got = http(relay.addr(), "GET", &path, &[("Range", &format!("bytes={start}-{}", end - 1))]).await;
    assert_eq!(got.status, 206, "{}", got.text());
    assert!(got.body == contents[start as usize..end as usize]);
    assert_eq!(machine.asked(), [(start, MIB), (start + MIB, MIB), (start + 2 * MIB, 7)]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_read_ahead_is_let_go_with_its_download_and_never_tried_again() {
    let relay = relay().await;
    let (downloads, hub_id) = hub(&relay).await;
    let contents = bytes(64 * MIB as usize);
    // The links cleared while the next piece is read: dropped at once.
    let machine = Scripted::new(contents.clone(), &[Does::Gives, Does::Holds]);
    let path = link(&hub_id, &on_a_machine(&downloads, &machine, 1));
    assert_eq!(head_when_up(relay.addr(), &path).await.status, 200);
    let _caller = head_alone(relay.addr(), &path).await;
    machine.asked_for(2).await;
    downloads.clear();
    machine.let_go().await;
    tokio::time::sleep(Duration::from_millis(600)).await;
    assert_eq!(machine.asked().len(), 2, "a cleared link's piece is never tried again");

    // The relay gone while the next piece is read, which then gets no answer:
    // nobody is there to try again for. The first piece came whole before, so the
    // download waits on that read alone, not on sending.
    let machine = Scripted::new(contents.clone(), &[Does::Gives, Does::Holds]);
    let path = link(&hub_id, &on_a_machine(&downloads, &machine, 1));
    let mut caller = head_alone(relay.addr(), &path).await;
    let mut first = vec![0u8; MIB as usize];
    tokio::time::timeout(Duration::from_secs(20), caller.read_exact(&mut first)).await.expect("the first piece comes").unwrap();
    assert!(first == contents[..MIB as usize]);
    machine.asked_for(2).await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(machine.waiting.load(Ordering::SeqCst), 1, "still being read");
    relay.shutdown().await.unwrap();
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(machine.waiting.load(Ordering::SeqCst), 1, "the relay going does not end the read by itself");
    machine.answer.notify_one();
    machine.let_go().await;
    tokio::time::sleep(Duration::from_millis(600)).await;
    assert_eq!(machine.asked().len(), 2, "never tried again for a caller that left");
}

/// Set only for [`cut_off_downloads_in_a_process_of_their_own`], run by
/// [`a_cut_off_download_is_on_the_hubs_log_with_nothing_that_names_it`].
const CUT_OFF_CHILD: &str = "PILL_HUB_TEST_CUT_OFF_CHILD";

/// Downloads really cut off, in a process of their own whose standard error
/// is the hub's log: a line each, saying why and how far, and no token,
/// address, file name, path or machine's words. A caller that stops reading
/// also shows how far ahead the machine is read: the piece being sent and
/// the next, never more.
#[test]
fn a_cut_off_download_is_on_the_hubs_log_with_nothing_that_names_it() {
    let out = std::process::Command::new(std::env::current_exe().expect("this test's own program"))
        .args(["--ignored", "--exact", "download_links_relay::cut_off_downloads_in_a_process_of_their_own", "--test-threads=1", "--nocapture"])
        .env(CUT_OFF_CHILD, "1")
        .output()
        .expect("a process of this test's own");
    let (told, log) = (String::from_utf8_lossy(&out.stdout).into_owned(), String::from_utf8_lossy(&out.stderr).into_owned());
    assert!(out.status.success(), "{told}{log}");
    // What the child did: `told <key> <value>` each.
    let told_of = |key: &str| -> Vec<&str> { told.lines().filter_map(|l| l.split_once("told ")).filter_map(|(_, l)| l.strip_prefix(key)?.strip_prefix(' ')).collect() };
    let lines: Vec<&str> = log.lines().filter_map(|l| l.split_once("pill-hub: a download was cut off: ").map(|(_, said)| said)).collect();
    let number = |line: &str, key: &str| -> u64 { line.split(' ').find_map(|f| f.strip_prefix(key)?.strip_prefix('=')).unwrap_or_else(|| panic!("no {key}: {line}")).parse().unwrap() };
    let whole = 64 * MIB;
    let wanted = [
        ("read failed", "pieces"),
        ("the file changed while it was read", "pieces"),
        ("the file changed while it was read", "pieces"),
        ("the file changed while it was read", "pieces"),
        ("the machine did not answer", "pieces"),
        ("the machine went away", "pieces"),
        ("access changed", "pieces"),
        ("the download's stream ended", "pieces"),
        ("access changed", "kept"),
        ("the relay gave no room in time", "pieces"),
    ];
    assert_eq!(lines.len(), wanted.len(), "a line for each cut off, none for the one that came whole: {log}");
    for (line, (reason, source)) in lines.iter().zip(wanted) {
        assert!(line.starts_with(&format!("reason={reason:?} source={source} bytes_sent=")), "{line}");
        assert_eq!(number(line, "declared_len"), whole, "{line}");
        assert!(number(line, "bytes_sent") < whole, "{line}");
        number(line, "elapsed_ms");
    }
    for line in &lines[..6] {
        assert_eq!(number(line, "bytes_sent"), MIB, "{line}");
    }
    // Stalled mid-piece: every piece sent, the one being sent and the next.
    let asked: u64 = told_of("asked")[0].parse().unwrap();
    assert_eq!(asked * MIB, number(lines[6], "bytes_sent") + 2 * MIB, "a piece ahead, and only one: {log}");
    let secrets = told_of("secret");
    assert!(secrets.len() >= wanted.len(), "{told}");
    for secret in secrets.into_iter().chain([MACHINE_SAYS, "quarterly-secrets"]) {
        assert!(!log.contains(secret), "{secret:?} is on the log: {log}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "run in a process of its own by a_cut_off_download_is_on_the_hubs_log_with_nothing_that_names_it"]
async fn cut_off_downloads_in_a_process_of_their_own() {
    if std::env::var_os(CUT_OFF_CHILD).is_none() {
        return;
    }
    let relay = relay().await;
    let addr = relay.addr();
    let dir = scratch();
    let (downloads, hub_id) = hub(&relay).await;
    println!("\ntold secret {hub_id}");
    let contents = bytes(64 * MIB as usize);
    let made = |machine: &Arc<Scripted>| {
        let minted = on_a_machine(&downloads, machine, 1);
        println!("told secret {}", minted.token);
        link(&hub_id, &minted)
    };
    // One that comes whole is not said.
    let small = Scripted::new(bytes(10), &[]);
    let path = made(&small);
    assert_eq!(head_when_up(addr, &path).await.status, 200);
    assert_eq!(http(addr, "GET", &path, &[]).await.body.len(), 10);
    // A piece that cannot be read, one that comes empty, a file seen to
    // change (at once, then at the second try), a machine that never answers
    // and one that goes away.
    for script in [
        vec![Does::Gives, Does::Fails],
        vec![Does::Gives, Does::GivesNothing],
        vec![Does::Gives, Does::Says(FILE_CHANGED)],
        vec![Does::Gives, Does::Says(MACHINE_WENT_AWAY), Does::Says(FILE_CHANGED)],
        vec![Does::Gives, Does::Says(MACHINE_DID_NOT_ANSWER), Does::Says(MACHINE_DID_NOT_ANSWER)],
        vec![Does::Gives, Does::Says(MACHINE_WENT_AWAY), Does::Says(MACHINE_WENT_AWAY)],
    ] {
        let machine = Scripted::new(contents.clone(), &script);
        let mut stream = head_alone(addr, &made(&machine)).await;
        tokio::time::timeout(Duration::from_secs(20), stream.read_to_end(&mut Vec::new())).await.expect("it ends").ok();
    }
    // A caller that stops reading, then the links cleared.
    let machine = Scripted::new(contents.clone(), &[]);
    let stream = head_alone(addr, &made(&machine)).await;
    machine.stalled().await;
    println!("told asked {}", machine.asked().len());
    downloads.clear();
    tokio::time::sleep(Duration::from_millis(500)).await;
    drop(stream);
    // A caller that stops reading, then leaves.
    let machine = Scripted::new(contents.clone(), &[]);
    let stream = head_alone(addr, &made(&machine)).await;
    machine.stalled().await;
    drop(stream);
    tokio::time::sleep(Duration::from_secs(2)).await;
    // A kept file, its caller stopped and the links cleared.
    let minted = downloads.mint(spec(kept(&dir, "quarterly-secrets.zip", &contents), contents.len() as u64, "application/zip", "quarterly-secrets.zip", 1)).unwrap();
    println!("told secret {}", minted.token);
    println!("told secret {}", dir.display());
    let _stream = head_alone(addr, &link(&hub_id, &minted)).await;
    tokio::time::sleep(Duration::from_secs(1)).await;
    downloads.clear();
    tokio::time::sleep(Duration::from_millis(500)).await;
    // A caller that stops reading, longer than the hub waits for room.
    let slow = self::relay().await;
    let (downloads, hub_id) = hub_with(&slow, HubOptions { credit_timeout: Duration::from_secs(1), ..HubOptions::default() }).await;
    let minted = on_a_machine(&downloads, &Scripted::new(contents.clone(), &[]), 1);
    println!("told secret {}", minted.token);
    let path = link(&hub_id, &minted);
    assert_eq!(head_when_up(slow.addr(), &path).await.status, 200);
    let _slow_caller = head_alone(slow.addr(), &path).await;
    tokio::time::sleep(Duration::from_secs(4)).await;
    let _ = std::fs::remove_dir_all(&dir);
}
