//! One search of a folder, timed: `measure <folder> <query> [names|contents] [regex]`.
//! Prints one JSON line: how many files and matches, how long, and what
//! answered.

use std::sync::atomic::AtomicBool;

use pill_proto::wire::{SearchFiles, SearchWhat};

fn main() {
    let mut args = std::env::args().skip(1);
    let folder = args.next().expect("a folder");
    let query = args.next().expect("a query");
    let what = match args.next().as_deref() {
        Some("names") => SearchWhat::Names,
        _ => SearchWhat::Contents,
    };
    let regex = args.next().as_deref() == Some("regex");
    let order = SearchFiles { id: "m".into(), within: vec![folder.clone()], folder, query, what, regex, limit: Some(100_000), index: what == SearchWhat::Names, ..SearchFiles::default() };
    let (send, take) = std::sync::mpsc::channel();
    let counting = std::thread::spawn(move || take.iter().count());
    let end = pill_files::search(&order, &AtomicBool::new(false), send);
    let sent = counting.join().unwrap();
    println!(
        "{}",
        serde_json::json!({ "files": end.files, "matches": end.matches, "sent": sent, "ms": end.ms, "via": end.via, "fell_back": end.fell_back, "error": end.error })
    );
}
