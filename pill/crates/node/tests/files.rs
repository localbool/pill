//! Files on the node, against a stand-in hub: a folder listed, a file read,
//! a folder searched with its matches streamed, and a search stopped.

mod common;

use std::time::Duration;

use common::*;
use pill_proto::wire::{HubFrame, ListFolder, ReadFile, SearchFiles, SearchWhat, StopSearch};

const SOON: Duration = Duration::from_secs(60);

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_folder_is_listed_read_and_searched_through_the_node_and_a_search_stops_when_asked() {
    let scratch = Scratch::new("files");
    let work = scratch.dir.join("work");
    std::fs::create_dir_all(work.join("src")).unwrap();
    std::fs::write(work.join(".gitignore"), "build/\n").unwrap();
    std::fs::write(work.join("src/main.rs"), "fn main() {\n    println!(\"needle\");\n}\n").unwrap();
    std::fs::create_dir_all(work.join("build")).unwrap();
    std::fs::write(work.join("build/out.rs"), "needle\n").unwrap();
    for n in 0..2_000 {
        std::fs::write(work.join("src").join(format!("many{n:04}.txt")), "hay\nneedle\nhay\nneedle\n").unwrap();
    }
    let within = vec![work.to_string_lossy().into_owned()];
    let hub = Hub::start().await;
    let mut node = NodeProcess::start(&scratch.dir, &hub.address(), free_port(), &[]);
    hub.hellos(1, SOON).await;

    assert!(hub.send(&HubFrame::ListFolder(ListFolder { id: "list-1".into(), path: within[0].clone(), within: within.clone(), after: None, limit: None, unrestricted: false, allowed_threads: None, ..ListFolder::default() })));
    let page = hub.wait("the folder's page", SOON, |seen| seen.folder_pages.get("list-1").cloned()).await;
    assert_eq!(page.error, None);
    assert_eq!(page.entries.iter().map(|entry| entry.name.as_str()).collect::<Vec<_>>(), [".gitignore", "build", "src"]);

    let file = work.join("src/main.rs").to_string_lossy().into_owned();
    assert!(hub.send(&HubFrame::ReadFile(ReadFile { id: "read-1".into(), path: file, within: within.clone(), offset: 3, length: Some(4), thread: None, unrestricted: false, allowed_threads: None, ..ReadFile::default() })));
    let piece = hub.wait("the file's piece", SOON, |seen| seen.file_pieces.get("read-1").cloned()).await;
    assert_eq!((piece.text.as_deref(), piece.size), (Some("main"), 38));

    // Outside the places it may read: refused.
    let elsewhere = scratch.dir.to_string_lossy().into_owned();
    assert!(hub.send(&HubFrame::ListFolder(ListFolder { id: "list-2".into(), path: elsewhere, within: within.clone(), after: None, limit: None, unrestricted: false, allowed_threads: None, ..ListFolder::default() })));
    let refused = hub.wait("the refusal", SOON, |seen| seen.folder_pages.get("list-2").cloned()).await;
    assert!(refused.error.unwrap_or_default().contains("not inside"));

    // A search: what `.gitignore` leaves out is not searched.
    let search = |id: &str, query: &str, limit: Option<u32>| {
        HubFrame::SearchFiles(SearchFiles {
            id: id.into(),
            folder: within[0].clone(),
            within: within.clone(),
            query: query.into(),
            what: SearchWhat::Contents,
            limit,
            ..SearchFiles::default()
        })
    };
    assert!(hub.send(&search("search-1", "println", None)));
    let frames = hub.wait("the search's end", SOON, |seen| seen.searches.get("search-1").filter(|frames| frames.iter().any(|frame| frame.end.is_some())).cloned()).await;
    let matches: Vec<_> = frames.iter().flat_map(|frame| frame.matches.clone()).collect();
    assert_eq!(matches.len(), 1);
    assert_eq!((matches[0].path.as_str(), matches[0].line), ("src/main.rs", Some(2)));
    let end = frames.last().unwrap().end.clone().unwrap();
    assert_eq!((end.via.as_str(), end.matches, end.stopped), ("walk", 1, false));

    // A search of many matches streams them in frames, and stops when asked.
    assert!(hub.send(&search("search-2", "needle", Some(100_000))));
    hub.wait("the first matches", SOON, |seen| seen.searches.get("search-2").filter(|frames| !frames.is_empty()).map(|_| ())).await;
    assert!(hub.send(&HubFrame::StopSearch(StopSearch { id: "search-2".into() })));
    let frames = hub.wait("the stopped search's end", SOON, |seen| seen.searches.get("search-2").filter(|frames| frames.iter().any(|frame| frame.end.is_some())).cloned()).await;
    let end = frames.last().unwrap().end.clone().unwrap();
    let sent: u64 = frames.iter().map(|frame| frame.matches.len() as u64).sum();
    eprintln!("stopped after {} matches in {} frames, {} ms: {end:?}", sent, frames.len(), end.ms);
    assert_eq!(sent, end.matches, "every match counted was sent");
    if end.stopped {
        assert!(end.matches < 4_001, "{end:?}");
    } else {
        // It ended before the stop arrived.
        assert_eq!(end.matches, 4_001);
    }
    assert!(!frames.iter().flat_map(|frame| &frame.matches).any(|found| found.path.starts_with("build/")));
    node.stop();
}

/// A file a thread wrote in the folder its node gave it (inside the node's
/// state, otherwise never read) opens from its reply; a climb out to another
/// thread's folder and a link to the home folder's keys do not.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_thread_reads_what_it_wrote_in_its_own_folder_and_nothing_past_it() {
    let scratch = Scratch::new("files-own");
    let hub = Hub::start().await;
    let node = NodeProcess::start(&scratch.dir, &hub.address(), free_port(), &[]);
    hub.hellos(1, SOON).await;
    let (thread, other) = (hub.new_thread_id(), hub.new_thread_id());
    let own = node.data.join("threads").join(thread.as_str());
    std::fs::create_dir_all(own.join("out")).unwrap();
    std::fs::write(own.join("lamp.svg"), "<svg/>").unwrap();
    std::fs::write(own.join("out/wave-lab.html"), "<p>waves</p>").unwrap();
    std::fs::create_dir_all(own.join(".ssh")).unwrap();
    std::fs::write(own.join(".ssh/id"), "a key").unwrap();
    let elsewhere = node.data.join("threads").join(other.as_str());
    std::fs::create_dir_all(&elsewhere).unwrap();
    std::fs::write(elsewhere.join("x"), "not yours").unwrap();
    let keys = scratch.dir.join("home/.ssh");
    std::fs::create_dir_all(&keys).unwrap();
    std::fs::write(keys.join("id"), "a key").unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(&keys, own.join("keys")).unwrap();

    let read = |id: &str, path: String| HubFrame::ReadFile(ReadFile { id: id.into(), path, within: Vec::new(), offset: 0, length: None, thread: Some(thread.clone()), unrestricted: false, allowed_threads: None, ..ReadFile::default() });
    let answer = |id: &'static str| hub.wait(id, SOON, move |seen| seen.file_pieces.get(id).cloned());

    assert!(hub.send(&read("own-1", "lamp.svg".into())));
    assert_eq!(answer("own-1").await.text.as_deref(), Some("<svg/>"));
    assert!(hub.send(&read("own-2", own.join("out/wave-lab.html").to_string_lossy().into_owned())));
    assert_eq!(answer("own-2").await.text.as_deref(), Some("<p>waves</p>"));

    for (id, path) in [
        ("own-3", format!("../{}/x", other.as_str())),
        ("own-4", own.join("..").join(other.as_str()).join("x").to_string_lossy().into_owned()),
        ("own-5", "keys/id".into()),
        ("own-6", ".ssh/id".into()),
        ("own-7", node.data.join("node.sqlite3").to_string_lossy().into_owned()),
    ] {
        assert!(hub.send(&read(id, path.clone())));
        let piece = hub.wait(id, SOON, |seen| seen.file_pieces.get(id).cloned()).await;
        assert!(piece.text.is_none() && piece.base64.is_none() && piece.error.is_some(), "{path} was read: {piece:?}");
    }
}

/// A member's own read (`unrestricted`): the node lists and reads anything
/// its user may, keys folders and its own state too, with a path a thread
/// names still in that thread's folder; a pipe is refused at once and the
/// node goes on answering. The same reads restricted, as an agent's are,
/// are refused as before.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_members_own_read_lists_and_reads_anything_and_an_agents_read_is_held_as_before() {
    let scratch = Scratch::new("files-unrestricted");
    let hub = Hub::start().await;
    let node = NodeProcess::start(&scratch.dir, &hub.address(), free_port(), &[]);
    hub.hellos(1, SOON).await;
    let thread = hub.new_thread_id();
    let own = node.data.join("threads").join(thread.as_str());
    std::fs::create_dir_all(own.join(".ssh")).unwrap();
    std::fs::write(own.join(".ssh/id"), "a key").unwrap();
    std::fs::write(own.join("lamp.svg"), "<svg/>").unwrap();
    let elsewhere = scratch.dir.join("elsewhere");
    std::fs::create_dir_all(elsewhere.join(".ssh")).unwrap();
    std::fs::write(elsewhere.join(".ssh/id_ed25519"), "PRIVATE KEY").unwrap();
    std::fs::write(elsewhere.join("plan.md"), "# Plan").unwrap();
    let text = |path: &std::path::Path| path.to_string_lossy().into_owned();
    let resolved = text(&std::fs::canonicalize(&elsewhere).unwrap());

    // Listed with no place named: every entry, dot files marked hidden, and
    // the folder it resolved to said back.
    let list = |id: &str, path: String, unrestricted: bool| HubFrame::ListFolder(ListFolder { id: id.into(), path, within: Vec::new(), after: None, limit: None, unrestricted, allowed_threads: None, ..ListFolder::default() });
    assert!(hub.send(&list("u-list-1", text(&elsewhere), true)));
    let page = hub.wait("the member's page", SOON, |seen| seen.folder_pages.get("u-list-1").cloned()).await;
    assert_eq!(page.error, None);
    assert_eq!(page.entries.iter().map(|e| (e.name.as_str(), e.hidden)).collect::<Vec<_>>(), [(".ssh", true), ("plan.md", false)]);
    assert_eq!(page.path, resolved);
    assert!(hub.send(&list("u-list-2", text(&elsewhere.join(".ssh")), true)));
    let keys = hub.wait("the keys folder", SOON, |seen| seen.folder_pages.get("u-list-2").cloned()).await;
    assert_eq!(keys.entries.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(), ["id_ed25519"]);
    // Restricted, the same listing names no place it may read.
    assert!(hub.send(&list("r-list-1", text(&elsewhere), false)));
    let refused = hub.wait("the agent's refusal", SOON, |seen| seen.folder_pages.get("r-list-1").cloned()).await;
    assert!(refused.error.is_some() && refused.entries.is_empty(), "{refused:?}");

    let read = |id: &str, path: String, thread: Option<pill_proto::ThreadId>, unrestricted: bool| {
        HubFrame::ReadFile(ReadFile { id: id.into(), path, within: Vec::new(), offset: 0, length: None, thread, unrestricted, allowed_threads: None, ..ReadFile::default() })
    };
    let answer = |id: &'static str| hub.wait(id, SOON, move |seen| seen.file_pieces.get(id).cloned());
    assert!(hub.send(&read("u-read-1", text(&elsewhere.join(".ssh/id_ed25519")), None, true)));
    assert_eq!(answer("u-read-1").await.text.as_deref(), Some("PRIVATE KEY"));
    // A path a thread names is in the folder this node gave it, keys and all.
    assert!(hub.send(&read("u-read-2", ".ssh/id".into(), Some(thread.clone()), true)));
    assert_eq!(answer("u-read-2").await.text.as_deref(), Some("a key"));
    assert!(hub.send(&read("u-read-3", "lamp.svg".into(), Some(thread.clone()), true)));
    assert_eq!(answer("u-read-3").await.text.as_deref(), Some("<svg/>"));
    // The same, restricted (an agent's read): refused, as before.
    assert!(hub.send(&read("r-read-1", ".ssh/id".into(), Some(thread.clone()), false)));
    let refused = answer("r-read-1").await;
    assert!(refused.text.is_none() && refused.error.is_some(), "{refused:?}");
    assert!(hub.send(&read("r-read-2", text(&elsewhere.join("plan.md")), None, false)));
    assert!(answer("r-read-2").await.error.is_some());

    // A pipe is refused at once, and the node answers the next read.
    #[cfg(unix)]
    {
        let pipe = elsewhere.join("pipe");
        let name = std::ffi::CString::new(pipe.as_os_str().as_encoded_bytes()).unwrap();
        // SAFETY: a path in a live C string.
        assert_eq!(unsafe { libc::mkfifo(name.as_ptr(), 0o600) }, 0);
        assert!(hub.send(&read("u-pipe", text(&pipe), None, true)));
        let piece = hub.wait("the pipe's refusal", Duration::from_secs(10), |seen| seen.file_pieces.get("u-pipe").cloned()).await;
        assert!(piece.error.unwrap_or_default().contains("not a file"));
        assert!(hub.send(&read("u-after-pipe", text(&elsewhere.join("plan.md")), None, true)));
        assert_eq!(answer("u-after-pipe").await.text.as_deref(), Some("# Plan"));
    }
}

/// Volumes, Quick Go-To and recent files, through the node: Home and one
/// startup disk listed and kept, a file found by a few letters and one in a
/// thread's own folder tagged with its thread, secrets never, a thread's
/// newest files in one look, and a read under a drive that is gone said to
/// be unmounted.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn volumes_quick_go_to_and_recent_files_answer_through_the_node() {
    use pill_proto::wire::{FindFiles, ListVolumes, RecentFiles};
    let scratch = Scratch::new("files-goto");
    let home = scratch.dir.join("home");
    std::fs::create_dir_all(home.join("src/components")).unwrap();
    std::fs::write(home.join("src/components/Sidebar.tsx"), "x").unwrap();
    std::fs::create_dir_all(home.join(".ssh")).unwrap();
    std::fs::write(home.join(".ssh/id_ed25519"), "a key").unwrap();
    let home_text = home.to_string_lossy().into_owned();
    let hub = Hub::start().await;
    let node = NodeProcess::start(&scratch.dir, &hub.address(), free_port(), &[("HOME", home_text.as_str())]);
    hub.hellos(1, SOON).await;
    let thread = hub.new_thread_id();
    let own = node.data.join("threads").join(thread.as_str());
    std::fs::create_dir_all(&own).unwrap();
    std::fs::write(own.join("report.md"), "# report").unwrap();
    std::fs::write(own.join(".env"), "SECRET=1").unwrap();

    assert!(hub.send(&HubFrame::ListVolumes(ListVolumes { id: "vol-1".into(), fresh: true })));
    let page = hub.wait("the volumes", SOON, |seen| seen.volumes_pages.get("vol-1").cloned()).await;
    assert_eq!(page.error, None);
    assert_eq!(page.volumes[0].id, "vol:home", "{:?}", page.volumes);
    assert_eq!(page.home, home_text);
    assert_eq!(page.volumes.iter().filter(|v| v.kind == pill_proto::VolumeKind::Internal).count(), 1, "{:?}", page.volumes);
    assert!(page.volumes_rev >= 1);
    // Kept: asked again, the same rev at once.
    assert!(hub.send(&HubFrame::ListVolumes(ListVolumes { id: "vol-2".into(), fresh: false })));
    let again = hub.wait("the volumes again", SOON, |seen| seen.volumes_pages.get("vol-2").cloned()).await;
    assert_eq!(again.volumes_rev, page.volumes_rev);

    // Found once the index has walked: never waited on, so asked until then.
    let find = |id: String, query: &str, hidden: bool| HubFrame::FindFiles(FindFiles { id, query: query.into(), include_hidden: hidden, ..FindFiles::default() });
    let mut n = 0;
    let found = loop {
        n += 1;
        let id = format!("find-{n}");
        assert!(hub.send(&find(id.clone(), "sidebar", false)));
        let found = hub.wait("hits", SOON, |seen| seen.files_found.get(&id).cloned()).await;
        if !found.hits.is_empty() || n > 100 {
            break found;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    };
    assert_eq!(found.hits[0].name, "Sidebar.tsx", "{found:?}");
    assert_eq!(found.hits[0].volume_id.as_deref(), Some("vol:home"));
    assert!(found.ms < 5_000);
    let mut n = 0;
    let report = loop {
        n += 1;
        let id = format!("report-{n}");
        assert!(hub.send(&find(id.clone(), "report", false)));
        let found = hub.wait("hits", SOON, |seen| seen.files_found.get(&id).cloned()).await;
        if !found.hits.is_empty() || n > 100 {
            break found;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    };
    assert_eq!(report.hits[0].name, "report.md", "{report:?}");
    assert_eq!(report.hits[0].thread_id.as_deref(), Some(thread.as_str()));
    for secret in ["id_ed25519", ".env"] {
        let id = format!("secret-{secret}");
        assert!(hub.send(&find(id.clone(), secret, true)));
        let found = hub.wait("no secret", SOON, |seen| seen.files_found.get(&id).cloned()).await;
        assert!(found.hits.iter().all(|hit| hit.name != secret), "{secret}: {found:?}");
    }

    assert!(hub.send(&HubFrame::RecentFiles(RecentFiles { id: "recent-1".into(), scope: pill_proto::RecentScope::Threads, ..RecentFiles::default() })));
    let recent = hub.wait("recent files", SOON, |seen| seen.recent_pages.get("recent-1").cloned()).await;
    let mine = recent.threads.iter().find(|group| group.thread_id == thread.as_str()).expect("the thread's folder");
    assert_eq!(mine.entries.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(), ["report.md"]);
    assert!(recent.files.is_empty(), "threads alone");

    // A read that fails is told why from the system's own failure alone:
    // a path on no drive seen before is simply not there (nothing more
    // said), and the folder never looked at again to find out.
    let gone = if cfg!(target_os = "macos") { "/Volumes/pill-no-such-drive/a" } else { "/mnt/pill-no-such-drive/a" };
    assert!(hub.send(&HubFrame::ListFolder(ListFolder { id: "gone-1".into(), path: gone.into(), within: Vec::new(), after: None, limit: None, unrestricted: true, allowed_threads: None, ..ListFolder::default() })));
    let page = hub.wait("the missing folder", SOON, |seen| seen.folder_pages.get("gone-1").cloned()).await;
    assert!(page.error.is_some());
    assert!(page.failure.is_empty(), "{page:?}");
    // Pill's own refusal (outside what an agent's read may read): no failure told.
    let outside = home.join("src").to_string_lossy().into_owned();
    let within = vec![home.join("elsewhere").to_string_lossy().into_owned()];
    assert!(hub.send(&HubFrame::ListFolder(ListFolder { id: "refused-1".into(), path: outside, within, after: None, limit: None, unrestricted: false, allowed_threads: None, ..ListFolder::default() })));
    let page = hub.wait("the refusal", SOON, |seen| seen.folder_pages.get("refused-1").cloned()).await;
    assert!(page.error.is_some());
    assert!(page.failure.is_empty(), "a refusal of Pill's own says nothing more: {page:?}");
    drop(node);
}
