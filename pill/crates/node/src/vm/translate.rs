//! What a whole harness in a VM and its driver on the machine say to each other,
//! where the two see one file at different places (`super::exec`, `vm-exec
//! --harness`).
//!
//! On macOS and Linux a VM has the machine's folders at the machine's own paths,
//! and nothing here changes one. On Windows `C:\x` is `/mnt/c/x` in the guest
//! (`super::paths`), and a harness told the first takes it for a name in its own
//! folder:
//!
//! - what a driver says over its harness's input is told by `super::exec`'s
//!   `with_guest_paths`, and OpenCode, which is a server, by [`relay`];
//! - what a harness says of a file its driver then looks for is told back
//!   ([`with_host_paths`]).
//!
//! A path is only ever changed where a message has one by its own rules, never in
//! what a person or a model said; and only into, or out of, a folder the VM shares.
//!
//! On every system a picture Codex makes is in the run's own home in the guest,
//! which goes with the run: it is taken out of there ([`Pictures`]).

use std::io::Write;
use std::path::PathBuf;

use pill_platform::sealed_root::at;
use serde_json::Value;

/// What a harness's driver is to have of a line its harness said.
pub(super) type Says = Box<dyn FnMut(Vec<u8>) -> Vec<u8> + Send>;

/// The most of one line that is held to be read whole: a longer one goes on as it
/// is.
const LINE_MOST: usize = 64 << 20;

/// What a harness says, told line by line.
pub(super) struct Lines {
    says: Says,
    held: Vec<u8>,
    /// The line under way is past [`LINE_MOST`].
    too_long: bool,
}

impl Lines {
    pub fn new(says: Says) -> Self {
        Self { says, held: Vec::new(), too_long: false }
    }

    /// Takes the next part of it, and writes the lines it ends to `out`.
    pub fn take(&mut self, part: &[u8], out: &mut impl Write) -> std::io::Result<()> {
        for piece in part.split_inclusive(|byte| *byte == b'\n') {
            let ends = piece.ends_with(b"\n");
            if self.too_long {
                out.write_all(piece)?;
                self.too_long = !ends;
                continue;
            }
            self.held.extend_from_slice(piece);
            if ends {
                let line = std::mem::take(&mut self.held);
                out.write_all(&(self.says)(line))?;
            } else if self.held.len() > LINE_MOST {
                self.too_long = true;
                out.write_all(&std::mem::take(&mut self.held))?;
            }
        }
        Ok(())
    }

    /// It says no more: what it left without an end goes on as it is.
    pub fn end(&mut self, out: &mut impl Write) -> std::io::Result<()> {
        out.write_all(&std::mem::take(&mut self.held))
    }
}

/// Whether `line` holds `name` anywhere: looked for before it is read, as it may
/// be megabytes.
fn holds(line: &[u8], name: &str) -> bool {
    line.windows(name.len()).any(|at| at == name.as_bytes())
}

/// `message` as the line it came as.
fn as_line(message: &Value, line: &[u8]) -> Vec<u8> {
    let mut told = message.to_string().into_bytes();
    if line.ends_with(b"\n") {
        told.push(b'\n');
    }
    told
}

/// `line`, one message of the harness `program`'s, with the path in it that its
/// driver looks for on the machine as `host` has it: the file of Pi's session,
/// which its driver opens it by again, and the folder a session of Muse Code's is
/// for, which its driver holds against its run's. Every other line is as it was,
/// and so is a path `host` has none for.
#[cfg(any(windows, test))]
pub(super) fn with_host_paths(program: &str, line: Vec<u8>, host: impl Fn(&str) -> Option<String>) -> Vec<u8> {
    let (name, at) = match program {
        "pi" => ("\"sessionFile\"", "/data/sessionFile"),
        "muse" => ("\"workspaceRoot\"", "/result/session/workspaceRoot"),
        _ => return line,
    };
    if !holds(&line, name) {
        return line;
    }
    let Ok(mut message) = serde_json::from_slice::<Value>(&line) else { return line };
    let Some(path) = message.pointer_mut(at) else { return line };
    let Some(seen) = path.as_str().and_then(host) else { return line };
    *path = seen.into();
    as_line(&message, &line)
}

/// Where the guest's `path` is on a Windows machine, where it leads into one of
/// `shares`, each a folder there and where the guest has it.
#[cfg(any(windows, test))]
pub(super) fn host_path_in(path: &str, shares: &[(String, String)]) -> Option<String> {
    shares.iter().find_map(|(host, guest)| {
        let rest = path.strip_prefix(guest.trim_end_matches('/'))?;
        let mut there = host.trim_end_matches('\\').to_owned();
        for part in rest.strip_prefix('/').or_else(|| rest.is_empty().then_some(""))?.split('/').filter(|part| !part.is_empty()) {
            // (No `..`, and nothing Windows would read as another name.)
            pill_platform::sealed_root::check_windows_name(part.as_ref()).ok()?;
            there.push('\\');
            there.push_str(part);
        }
        Some(there)
    })
}

/// The pictures of one run of Codex's, taken out of its home in the guest.
pub(super) struct Pictures {
    /// The VM's scratch folder, on the machine.
    pub scratch: PathBuf,
    /// The run's home, a folder of it. (On Windows its folder of pictures alone is
    /// there: `super::exec`'s `with_kept_sessions`.)
    pub home: String,
    /// The folder of pictures of the run's own home on the machine, where the
    /// engine takes them from.
    pub to: PathBuf,
}

/// Codex's folder of pictures, in its home.
pub(super) const PICTURES: &str = "generated_images";
/// Where a message of Codex's says a picture is, in the order its driver looks.
const SAVED_AT: [&str; 2] = ["savedPath", "saved_path"];
/// The largest picture taken: the engine takes none that is larger.
const PICTURE_MOST: u64 = 24 << 20;

impl Pictures {
    /// `line`, one message of Codex's, with the picture it says it made where the
    /// machine has it from now on; or with no place at all, where it could not be
    /// taken: what the guest calls it is never passed on, for on the machine it may
    /// be another run's. Every other line is as it was, byte for byte.
    pub fn told(&self, line: Vec<u8>) -> Vec<u8> {
        // (A name may be written with escapes, which its driver reads all the same.)
        if !["savedPath", "saved_path", "\\u"].into_iter().any(|name| holds(&line, name)) {
            return line;
        }
        let Ok(mut message) = serde_json::from_slice::<Value>(&line) else { return line };
        let Some(item) = message.pointer_mut("/params/item").filter(|item| matches!(item["type"].as_str(), Some("imageGeneration" | "image_generation"))) else { return line };
        // Its driver reads one of the two: both are said to be where the first is.
        let Some(said) = SAVED_AT.into_iter().filter_map(|name| item.get(name)).find(|said| !said.is_null()) else { return line };
        let there = self.take(said.as_str().unwrap_or_default()).map_or_else(
            |err| {
                let _ = writeln!(std::io::stderr(), "pill: a picture Codex made could not be taken out of its Isolated VM: {err}");
                Value::Null
            },
            |there| there.to_string_lossy().into_owned().into(),
        );
        for name in SAVED_AT {
            if let Some(said) = item.get_mut(name) {
                *said = there.clone();
            }
        }
        as_line(&message, &line)
    }

    /// Copies the picture the guest calls `path`, and says where to. Read by names
    /// in folders held open, no link followed: the guest writes there.
    fn take(&self, path: &str) -> std::io::Result<PathBuf> {
        use std::io::{Error, Read};
        // By the run's own folder, whose name no other has: Codex may say the way
        // there otherwise than it was told it.
        let (_, below) = path.split_once(&format!("/{}/{PICTURES}/", self.home)).ok_or_else(|| Error::other("it is not in its folder of pictures"))?;
        let mut folders: Vec<&str> = below.split('/').collect();
        let name = folders.pop().unwrap_or_default();
        super::exec::plain_name(name)?;
        let mut held = at::open_dir(&super::exec::open_scratch(&self.scratch)?, self.home.as_ref())?;
        for folder in std::iter::once(PICTURES).chain(folders) {
            super::exec::plain_name(folder)?;
            held = at::open_dir(&held, folder.as_ref())?;
        }
        let from = at::open_file(&held, name.as_ref(), at::OpenFile::read().nonblocking())?;
        if !from.metadata()?.is_file() {
            return Err(Error::other("it is no plain file"));
        }
        // Whole or not at all, by a name of this run's.
        let to = self.to.join(&self.home);
        std::fs::create_dir_all(&to)?;
        let (part, there) = (to.join(format!("{}.part", uuid::Uuid::new_v4().simple())), to.join(name));
        let copied = std::fs::File::create_new(&part).and_then(|mut out| std::io::copy(&mut from.take(PICTURE_MOST + 1), &mut out)).and_then(|size| if size > PICTURE_MOST { Err(Error::other("it is too large")) } else { std::fs::rename(&part, &there) });
        if let Err(err) = copied {
            let _ = std::fs::remove_file(&part);
            return Err(err);
        }
        Ok(there)
    }
}

/// OpenCode in the guest of a Windows machine, whose driver speaks HTTP to it.
#[cfg(any(windows, test))]
mod http {
    use std::sync::Arc;

    use bytes::Bytes;
    use http_body_util::combinators::UnsyncBoxBody;
    use http_body_util::{BodyExt, Full, Limited};
    use hyper::header::{CONTENT_LENGTH, HeaderValue, TRANSFER_ENCODING};
    use hyper::{Request, Response, StatusCode};
    use hyper_util::rt::TokioIo;
    use serde_json::Value;

    /// Where a path of the machine's is in the guest, if it is.
    pub type ToGuest = Arc<dyn Fn(&str) -> Option<String> + Send + Sync>;

    /// The header that names the folder a request is for.
    const DIRECTORY: &str = "x-opencode-directory";
    /// The most of one request that is held to be read whole.
    const BODY_MOST: usize = 64 << 20;

    /// Carries one connection of the driver's to the guest's server, and tells each
    /// request's paths as `guest` has them: the folder it is for, the one a session
    /// is made in, the files a message has. An answer goes back as it comes. Ends as
    /// either side does.
    pub async fn relay<D, G>(driver: D, server: G, guest: ToGuest)
    where
        D: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
        G: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
    {
        let Ok((sender, connection)) = hyper::client::conn::http1::handshake::<_, UnsyncBoxBody<Bytes, hyper::Error>>(TokioIo::new(server)).await else { return };
        let sender = Arc::new(tokio::sync::Mutex::new(sender));
        let service = hyper::service::service_fn(move |request: Request<hyper::body::Incoming>| {
            let (sender, guest) = (sender.clone(), guest.clone());
            async move {
                let request = match told(request, &*guest).await {
                    Ok(request) => request,
                    Err(status) => {
                        let mut refused = Response::new(Full::new(Bytes::new()).map_err(|never| match never {}).boxed_unsync());
                        *refused.status_mut() = status;
                        return Ok(refused);
                    }
                };
                // One that fails ends the driver's connection, as the guest's ended.
                sender.lock().await.send_request(request).await.map(|answer| answer.map(BodyExt::boxed_unsync))
            }
        });
        let serving = hyper::server::conn::http1::Builder::new().serve_connection(TokioIo::new(driver), service);
        tokio::pin!(serving, connection);
        let mut there = true;
        loop {
            tokio::select! {
                _ = &mut serving => return,
                // What it answered last still goes to the driver, and no more is asked.
                _ = &mut connection, if there => {
                    there = false;
                    serving.as_mut().graceful_shutdown();
                }
            }
        }
    }

    async fn told(request: Request<hyper::body::Incoming>, guest: &(dyn Fn(&str) -> Option<String> + Send + Sync)) -> Result<Request<UnsyncBoxBody<Bytes, hyper::Error>>, StatusCode> {
        let (mut head, body) = request.into_parts();
        if let Some(seen) = head.headers.get(DIRECTORY).and_then(|said| said.to_str().ok()).and_then(|said| guest(&decoded(said)?)) {
            head.headers.insert(DIRECTORY, HeaderValue::from_str(&encoded(&seen)).map_err(|_| StatusCode::BAD_REQUEST)?);
        }
        if hyper::body::Body::is_end_stream(&body) {
            return Ok(Request::from_parts(head, body.boxed_unsync()));
        }
        let whole = Limited::new(body, BODY_MOST).collect().await.map_err(|_| StatusCode::PAYLOAD_TOO_LARGE)?.to_bytes();
        let whole = with_guest_paths(&whole, guest).map_or(whole, Bytes::from);
        head.headers.remove(TRANSFER_ENCODING);
        head.headers.insert(CONTENT_LENGTH, HeaderValue::from(whole.len()));
        Ok(Request::from_parts(head, Full::new(whole).map_err(|never| match never {}).boxed_unsync()))
    }

    /// A request's `body` with its paths as `guest` has them. None: it has none.
    pub fn with_guest_paths(body: &[u8], guest: &(dyn Fn(&str) -> Option<String> + Send + Sync)) -> Option<Vec<u8>> {
        let mut message: Value = serde_json::from_slice(body).ok()?;
        let mut changed = false;
        if let Some(folder) = message.pointer_mut("/location/directory")
            && let Some(seen) = folder.as_str().and_then(guest)
        {
            *folder = seen.into();
            changed = true;
        }
        for file in message.get_mut("files").and_then(Value::as_array_mut).into_iter().flatten() {
            if let Some(uri) = file.get_mut("uri")
                && let Some(seen) = uri.as_str().and_then(|uri| guest(&decoded(uri.strip_prefix("file:///")?)?))
            {
                *uri = format!("file://{}", encoded(&seen)).into();
                changed = true;
            }
        }
        changed.then(|| message.to_string().into_bytes())
    }

    /// `text` with what stands for a byte in it (`%5C`) as that byte.
    pub fn decoded(text: &str) -> Option<String> {
        let mut out = Vec::with_capacity(text.len());
        let mut bytes = text.bytes();
        while let Some(byte) = bytes.next() {
            out.push(match byte {
                b'%' => {
                    let digit = |byte: u8| char::from(byte).to_digit(16);
                    (digit(bytes.next()?)? * 16 + digit(bytes.next()?)?) as u8
                }
                byte => byte,
            });
        }
        String::from_utf8(out).ok()
    }

    /// `text` as OpenCode's driver writes a path in an address.
    pub fn encoded(text: &str) -> String {
        text.bytes().map(|byte| if byte.is_ascii_alphanumeric() || b"-_.~/".contains(&byte) { char::from(byte).to_string() } else { format!("%{byte:02X}") }).collect()
    }
}

#[cfg(windows)]
pub(super) use http::{ToGuest, relay};

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn shares() -> Vec<(String, String)> {
        [(r"C:\Users\ada\work", "/mnt/c/Users/ada/work"), (r"D:\data\vm\i\vm-1\tmp", "/mnt/d/data/vm/i/vm-1/tmp")].map(|(host, guest)| (host.to_owned(), guest.to_owned())).to_vec()
    }

    #[test]
    fn a_guests_path_is_the_machines_only_in_a_folder_the_vm_shares() {
        let host = |path: &str| host_path_in(path, &shares());
        assert_eq!(host("/mnt/c/Users/ada/work").as_deref(), Some(r"C:\Users\ada\work"));
        assert_eq!(host("/mnt/d/data/vm/i/vm-1/tmp/pill-pi-sessions/a b.jsonl").as_deref(), Some(r"D:\data\vm\i\vm-1\tmp\pill-pi-sessions\a b.jsonl"));
        for none in ["/mnt/c/Users/ada/work-beside/x", "/mnt/c/Users/ada", "/mnt/c/Users/ada/work/../.ssh/id", "/mnt/c/Users/ada/work/x:y", r"/mnt/c/Users/ada/work/a\b", "/mnt/c/Users/ada/work/nul", "/home/pill/x", "", "work/x"] {
            assert_eq!(host(none), None, "{none}");
        }
    }

    #[test]
    fn a_driver_is_told_where_the_machine_has_what_it_looks_for_and_nothing_else_changes() {
        let told = |program: &str, message: &Value| serde_json::from_slice::<Value>(&with_host_paths(program, format!("{message}\n").into_bytes(), |path| host_path_in(path, &shares()))).unwrap();
        let state = |file: &str| json!({ "id": "zeron-1", "type": "response", "command": "get_state", "success": true, "data": { "sessionId": "s", "sessionFile": file } });
        let (there, here) = ("/mnt/d/data/vm/i/vm-1/tmp/pill-pi-sessions/s.jsonl", r"D:\data\vm\i\vm-1\tmp\pill-pi-sessions\s.jsonl");
        assert_eq!(told("pi", &state(there)), state(here));
        let read = |root: &str| json!({ "jsonrpc": "2.0", "id": 2, "result": { "session": { "workspaceRoot": root } } });
        assert_eq!(told("muse", &read("/mnt/c/Users/ada/work")), read(r"C:\Users\ada\work"));
        // Not another's, nor what a model said, nor a place the machine has not.
        for (program, line) in [
            ("codex", state(there).to_string()),
            ("pi", state("/home/pill/.pi/s.jsonl").to_string()),
            ("pi", format!(r#"{{ "type":"message_end","message":{{"text":"\"sessionFile\" {there}"}} }}"#)),
            ("muse", format!(r#"{{ "method":"item","params":{{"workspaceRoot":"{there}"}} }}"#)),
            ("pi", "\"sessionFile\" no json".to_owned()),
        ] {
            assert_eq!(with_host_paths(program, line.clone().into_bytes(), |path| host_path_in(path, &shares())), line.as_bytes(), "{line}");
        }
    }

    #[test]
    fn what_a_harness_says_is_told_by_whole_lines_however_it_comes() {
        let mut lines = Lines::new(Box::new(|line| [b"<", line.trim_ascii_end(), b">\n"].concat()));
        let mut out = Vec::new();
        for part in ["on", "e\ntwo\n", "", "\nthr", "ee", "\nlast"] {
            lines.take(part.as_bytes(), &mut out).unwrap();
        }
        assert_eq!(out, b"<one>\n<two>\n<>\n<three>\n");
        lines.end(&mut out).unwrap();
        assert!(out.ends_with(b"<three>\nlast"));
        // One too long to hold goes on as it is, and the next is told again.
        let mut out = Vec::new();
        let long = vec![b'x'; LINE_MOST + 1];
        lines.take(&long, &mut out).unwrap();
        lines.take(b"yz\nnext\n", &mut out).unwrap();
        assert!(out.starts_with(&long) && out.ends_with(b"xyz\n<next>\n"));
    }

    /// A picture is in the run's home on the machine before its driver is told of
    /// it; and nothing the guest names or plants has another file taken for one.
    #[test]
    fn a_picture_is_taken_out_of_the_guest_and_no_other_file_is() {
        let base = std::env::temp_dir().join(format!("pill-pictures-{}", uuid::Uuid::new_v4().simple()));
        let base = { std::fs::create_dir_all(&base).unwrap(); super::super::paths::resolved(&base) };
        let (scratch, to) = (base.join("tmp"), base.join("homes").join("codex").join(PICTURES));
        let made = scratch.join("pill-codex-home-1").join(PICTURES);
        std::fs::create_dir_all(made.join("thread")).unwrap();
        std::fs::write(made.join("thread").join("ig 1.png"), b"a picture").unwrap();
        std::fs::write(scratch.join("secret"), b"no picture").unwrap();
        let pictures = Pictures { scratch: scratch.clone(), home: "pill-codex-home-1".into(), to: to.clone() };
        let item = |name: &str, path: &str| json!({ "method": "item/completed", "params": { "threadId": "t", "item": { "type": "imageGeneration", "id": "ig", name: path, "result": "aGk=" } } });
        let told = |message: &Value| serde_json::from_slice::<Value>(&pictures.told(format!("{message}\n").into_bytes())).unwrap();
        // Wherever the guest has its home.
        for (name, home) in [("savedPath", "/home/pill/.codex-homes"), ("saved_path", scratch.to_str().unwrap())] {
            let there = to.join("pill-codex-home-1").join("ig 1.png");
            assert_eq!(told(&item(name, &format!("{home}/pill-codex-home-1/{PICTURES}/thread/ig 1.png"))), item(name, there.to_str().unwrap()));
            assert_eq!(std::fs::read(&there).unwrap(), b"a picture");
            std::fs::remove_file(&there).unwrap();
        }
        // Refused, its place is no place: the machine's own may well be there.
        let nowhere = |name: &str| {
            let mut none = item(name, "");
            none["params"]["item"][name] = Value::Null;
            none
        };
        let refused = |path: &str| assert_eq!(told(&item("savedPath", path)), nowhere("savedPath"), "{path}");
        let others = to.join("pill-codex-home-0");
        std::fs::create_dir_all(&others).unwrap();
        std::fs::write(others.join("p.png"), b"another run's").unwrap();
        refused(others.join("p.png").to_str().unwrap());
        // Nor by its other name beside the first, nor by a name in disguise.
        let mut both = item("savedPath", "/x");
        both["params"]["item"]["saved_path"] = others.join("p.png").to_str().unwrap().into();
        let said = told(&both);
        assert!(said["params"]["item"]["savedPath"].is_null() && said["params"]["item"]["saved_path"].is_null(), "{said}");
        let disguised = item("savedPath", others.join("p.png").to_str().unwrap()).to_string().replace("savedPath", "s\\u0061vedPath");
        assert_eq!(serde_json::from_slice::<Value>(&pictures.told(disguised.into_bytes())).unwrap(), nowhere("savedPath"));
        for path in ["/etc/passwd", "", &format!("/x/pill-codex-home-2/{PICTURES}/a.png"), &format!("/x/pill-codex-home-1/{PICTURES}/../../secret"), &format!("/x/pill-codex-home-1/{PICTURES}/thread"), &format!("/x/pill-codex-home-1/{PICTURES}/"), &format!("/x/pill-codex-home-1/{PICTURES}/gone.png")] {
            refused(path);
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(scratch.join("secret"), made.join("link.png")).unwrap();
            std::os::unix::fs::symlink(&scratch, made.join("up")).unwrap();
            refused(&format!("/x/pill-codex-home-1/{PICTURES}/link.png"));
            refused(&format!("/x/pill-codex-home-1/{PICTURES}/up/secret"));
        }
        std::fs::File::create(made.join("large.png")).unwrap().set_len(PICTURE_MOST + 1).unwrap();
        refused(&format!("/x/pill-codex-home-1/{PICTURES}/large.png"));
        assert_eq!(std::fs::read_dir(to.join("pill-codex-home-1")).unwrap().count(), 0, "nothing is left of one that was refused");
        // Any other line, byte for byte.
        for line in [r#"{ "method":"item/completed","params":{"item":{"type":"agentMessage","text":"\"savedPath\""}} }"#, r#"{ "params":{"item":{"type":"imageGeneration","savedPath":null}} }"#, "\"savedPath\" no json", r#"{ "params":{"item":{"type":"agentMessage","text":"\u001b[1m"}} }"#] {
            assert_eq!(pictures.told(line.into()), line.as_bytes());
        }
        let _ = std::fs::remove_dir_all(&base);
    }

    fn on_mnt(path: &str) -> Option<String> {
        let rest = path.strip_prefix(r"C:\").or_else(|| path.strip_prefix("C:/"))?;
        Some(format!("/mnt/c/{}", rest.replace('\\', "/")))
    }

    #[test]
    fn opencodes_messages_name_the_guests_folder_and_files() {
        let told = |body: &Value| http::with_guest_paths(body.to_string().as_bytes(), &on_mnt).map(|told| serde_json::from_slice::<Value>(&told).unwrap());
        assert_eq!(told(&json!({ "location": { "directory": r"C:\a b\w" }, "agent": "plan" })), Some(json!({ "location": { "directory": "/mnt/c/a b/w" }, "agent": "plan" })));
        let prompt = |uri: &str| json!({ "text": r"read C:\a\x", "files": [{ "uri": uri, "name": "p#1.png" }, { "uri": "https://example.com/C:/x" }] });
        assert_eq!(told(&prompt("file:///C:/a%20b/p%231.png")), Some(prompt("file:///mnt/c/a%20b/p%231.png")));
        for none in [prompt("file:///D:/x.png"), json!({ "text": r"C:\a\x" }), json!(null)] {
            assert_eq!(told(&none), None, "{none}");
        }
        assert_eq!(http::decoded(&http::encoded(r"C:\Users\ada\été 100%")).as_deref(), Some(r"C:\Users\ada\été 100%"));
        assert_eq!((http::decoded("a%2"), http::decoded("%zz"), http::decoded("%FF")), (None, None, None));
    }

    /// Over one connection, as its driver keeps it: each request told, an answer
    /// that never ends passed on as it comes, and the end of either side the other's.
    #[tokio::test]
    async fn opencode_is_reached_through_the_relay_and_told_the_guests_paths() {
        use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
        let (mut driver, near) = tokio::io::duplex(1 << 16);
        let (far, server) = tokio::io::duplex(1 << 16);
        let relayed = tokio::spawn(http::relay(near, far, std::sync::Arc::new(on_mnt)));
        let served = tokio::spawn(async move {
            let mut server = BufReader::new(server);
            let mut asked = Vec::new();
            for n in 0..3 {
                let (mut head, mut length) = (Vec::new(), 0);
                loop {
                    let mut line = String::new();
                    server.read_line(&mut line).await.unwrap();
                    if line.trim().is_empty() {
                        break;
                    }
                    if let Some(said) = line.to_ascii_lowercase().strip_prefix("content-length: ") {
                        length = said.trim().parse().unwrap();
                    }
                    head.push(line.trim().to_owned());
                }
                let mut body = vec![0; length];
                server.read_exact(&mut body).await.unwrap();
                asked.push((head, String::from_utf8(body).unwrap()));
                let answer = if n < 2 { "HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\nok".to_owned() } else { "HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n5\r\nfirst\r\n".to_owned() };
                server.write_all(answer.as_bytes()).await.unwrap();
            }
            (server, asked)
        });
        let within = std::time::Duration::from_secs(20);
        let until = async |driver: &mut tokio::io::DuplexStream, end: &str| {
            let mut said = String::new();
            while !said.contains(end) {
                let mut part = [0; 1024];
                let n = tokio::time::timeout(within, driver.read(&mut part)).await.expect("in time").unwrap();
                assert!(n > 0, "ended: {said}");
                said.push_str(std::str::from_utf8(&part[..n]).unwrap());
            }
        };
        let body = json!({ "location": { "directory": r"C:\w" } }).to_string();
        driver.write_all(format!("POST /api/session HTTP/1.1\r\nhost: x\r\nauthorization: Basic eA==\r\nx-opencode-directory: C%3A%5Cw\r\ncontent-length: {}\r\n\r\n{body}", body.len()).as_bytes()).await.unwrap();
        until(&mut driver, "\r\n\r\nok").await;
        driver.write_all(b"GET /api/model HTTP/1.1\r\nhost: x\r\nx-opencode-directory: D%3A%5Cw\r\n\r\n").await.unwrap();
        until(&mut driver, "\r\n\r\nok").await;
        driver.write_all(b"GET /api/event HTTP/1.1\r\nhost: x\r\n\r\n").await.unwrap();
        until(&mut driver, "first").await;
        let (mut server, asked) = served.await.unwrap();
        assert_eq!(asked[0].0[0], "POST /api/session HTTP/1.1");
        assert!(asked[0].0.iter().any(|line| line == "x-opencode-directory: /mnt/c/w") && asked[0].0.iter().any(|line| line == "authorization: Basic eA=="), "{asked:?}");
        assert_eq!(serde_json::from_str::<Value>(&asked[0].1).unwrap(), json!({ "location": { "directory": "/mnt/c/w" } }));
        assert!(asked[1].0.iter().any(|line| line == "x-opencode-directory: D%3A%5Cw"), "one the guest has not is as it was: {asked:?}");
        server.write_all(b"4\r\nnext\r\n").await.unwrap();
        until(&mut driver, "next").await;
        drop(server);
        let mut rest = Vec::new();
        let _ = tokio::time::timeout(within, driver.read_to_end(&mut rest)).await.expect("the driver's connection ends as the guest's does");
        tokio::time::timeout(within, relayed).await.expect("and the relay").unwrap();
    }
}
