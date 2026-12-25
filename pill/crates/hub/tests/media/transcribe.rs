//! What a channel receives, made into words for a thread: a stored voice
//! note written down by a stand-in transcription model, and never a fetch
//! of an address a plugin gave; and the
//! hub's one webhook address for channels, which takes nothing for a
//! channel the record does not have.

use crate::common;

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpListener};
use std::sync::{Arc, Mutex};

use common::*;
use pill_hub::channels::{words, Transcriber};
use pill_hub::{Config, Hub, ManualClock};
use pill_plugin::manifest::{Address, PartKind};
use pill_plugin::protocol::{Part, Received, Target};
use serde_json::{json, Value};

#[derive(Clone, Debug)]
struct Seen {
    method: String,
    path: String,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

impl Seen {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(key, _)| key.eq_ignore_ascii_case(name)).map(|(_, value)| value.as_str())
    }
}

struct Standin {
    addr: SocketAddr,
    seen: Arc<Mutex<Vec<Seen>>>,
}

impl Standin {
    fn start(answer: impl Fn(&Seen) -> (u16, &'static str, Vec<u8>) + Send + Sync + 'static) -> Standin {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let seen: Arc<Mutex<Vec<Seen>>> = Arc::default();
        let (kept, answer) = (seen.clone(), Arc::new(answer));
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(stream) = stream else { return };
                let (kept, answer) = (kept.clone(), answer.clone());
                std::thread::spawn(move || serve(stream, &kept, answer.as_ref()));
            }
        });
        Standin { addr, seen }
    }

    fn url(&self) -> String {
        format!("http://{}", self.addr)
    }

    fn seen(&self, path: &str) -> Vec<Seen> {
        self.seen.lock().unwrap().iter().filter(|seen| seen.path.starts_with(path)).cloned().collect()
    }
}

#[allow(clippy::type_complexity)]
fn serve(stream: std::net::TcpStream, kept: &Mutex<Vec<Seen>>, answer: &(dyn Fn(&Seen) -> (u16, &'static str, Vec<u8>) + Send + Sync)) {
    let mut reader = BufReader::new(stream);
    let mut line = String::new();
    if reader.read_line(&mut line).is_err() {
        return;
    }
    let mut words = line.split_whitespace();
    let (method, path) = (words.next().unwrap_or_default().to_owned(), words.next().unwrap_or_default().to_owned());
    let mut headers = Vec::new();
    let mut length = 0usize;
    loop {
        let mut header = String::new();
        if reader.read_line(&mut header).is_err() || header.trim().is_empty() {
            break;
        }
        let (name, value) = header.split_once(':').unwrap_or_default();
        if name.trim().eq_ignore_ascii_case("content-length") {
            length = value.trim().parse().unwrap_or(0);
        }
        headers.push((name.trim().to_owned(), value.trim().to_owned()));
    }
    let mut body = vec![0; length];
    if reader.read_exact(&mut body).is_err() {
        return;
    }
    let seen = Seen { method, path, headers, body };
    let (status, kind, said) = answer(&seen);
    kept.lock().unwrap().push(seen);
    let head = format!("HTTP/1.1 {status} {}\r\ncontent-type: {kind}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n", if status < 300 { "OK" } else { "Failed" }, said.len());
    let stream = reader.get_mut();
    let _ = stream.write_all(head.as_bytes());
    let _ = stream.write_all(&said);
    let _ = stream.flush();
}

const AUDIO: &[u8] = b"\x00\x01stand-in voice note audio\x02";

fn transcription_model() -> Standin {
    Standin::start(|seen| {
        let json = |status: u16, value: Value| (status, "application/json", value.to_string().into_bytes());
        match (seen.method.as_str(), seen.path.as_str()) {
            ("GET", "/media/Audio%20Message.caf") => (200, "audio/x-caf", AUDIO.to_vec()),
            ("POST", "/v1/audio/transcriptions") => {
                let body = &seen.body;
                let has = |needle: &[u8]| body.windows(needle.len()).any(|window| window == needle);
                if has(AUDIO) && has(b"name=\"model\"\r\n\r\nstand-in-transcriber\r\n") && seen.header("authorization") == Some("Bearer a-transcription-key") {
                    json(200, json!({ "text": " Book the venue for Friday. " }))
                } else {
                    json(400, json!({ "error": { "message": "no file or no model" } }))
                }
            }
            _ => json(404, json!({ "message": "no such path" })),
        }
    })
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_voice_note_is_written_down_and_the_hub_never_fetches_a_plugins_address() {
    let standin = transcription_model();
    let client = pill_hub::decisions::https(&[]).unwrap();
    let from = Target { kind: Address::Phone, address: "+15550000001".into() };
    // A spec-1 plugin names its files by address: the words say so, and
    // nothing is fetched from it, however reachable it is.
    let note = Part { url: Some(format!("{}/media/Audio%20Message.caf", standin.url())), ..Part::of(PartKind::VoiceNote) };
    let picture = Part { url: Some("https://files.invalid/p.jpg".into()), ..Part::of(PartKind::Image) };
    let received = Received::of(from, vec![Part::text("Here is the plan"), note, picture], 0);
    let said = words(&received);
    assert_eq!(said, format!("Here is the plan\n(voice_note) {}/media/Audio%20Message.caf\n(image) https://files.invalid/p.jpg", standin.url()));
    assert!(standin.seen("/media").is_empty(), "the hub fetched a plugin's address");
    // A stored voice note's bytes are written down by the transcription model.
    let transcriber = Transcriber { address: format!("{}/v1", standin.url()), key: Some("a-transcription-key".into()), model: "stand-in-transcriber".into() };
    let said = transcriber.write_down(&client, "Audio Message.caf", AUDIO).await.unwrap();
    assert_eq!(said, "Book the venue for Friday.");
    // A model that cannot write it down says why.
    let wrong = Transcriber { model: "another".into(), ..transcriber };
    let why = wrong.write_down(&client, "Audio Message.caf", AUDIO).await.unwrap_err();
    assert!(why.contains("the transcription model answered 400"), "{why}");
    assert!(standin.seen("/media").is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_hubs_webhook_address_takes_nothing_for_a_channel_it_does_not_run() {
    let scratch = Scratch::new("hooks");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let clock = Arc::new(ManualClock::at(1_900_000_000_000));
    let mut config = Config::at(&data);
    config.hooks = Some("127.0.0.1:0".into());
    pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let address = hub.hooks_address.expect("the webhook listener");
    assert_eq!(std::fs::read_to_string(data.join(pill_hub::HOOKS_ADDRESS_FILE)).unwrap(), address.to_string());
    assert!(hub.channels.running().is_empty(), "the record has no channels yet");
    // Posted again while the answer is 503: on a busy machine the hub may
    // not look the name up in time, and says so.
    let answer = wait("an answer other than 503", SOON, || {
        let mut stream = std::net::TcpStream::connect(address).unwrap();
        stream.write_all(b"POST /hooks/imessage HTTP/1.1\r\nhost: hub\r\ncontent-length: 2\r\nconnection: close\r\n\r\n{}").unwrap();
        let mut answer = String::new();
        stream.read_to_string(&mut answer).unwrap();
        Some(answer).filter(|answer| !answer.starts_with("HTTP/1.1 503"))
    });
    assert!(answer.starts_with("HTTP/1.1 404"), "{answer}");
    hub.stop().await;
}
