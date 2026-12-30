//! Memory Wave M5.2: the curated tier's backfill for a shadow benchmark.
//!
//! - Its walk names every curated document once, in a stable order, a
//!   page at a time, and only the kinds asked for.
//! - A record opened again is brought in step with its rows, never made
//!   again from nothing: the words a write derives come back to a document
//!   indexed without them, one whose row left goes, and what an enrichment
//!   gave (its aliases, the older document it supersedes) is kept. So is it
//!   by a backfill's refresh.
//! - Opened again unchanged, every kind is left byte for byte. A document
//!   whose row is gone or no longer in force goes, with every edge into
//!   it; walls are derived again (an ask whose thread the record no
//!   longer has at all is a contact's, while a removed thread's ask keeps
//!   whose it was; a project sealed away takes its compartment, enrichment
//!   kept); and what the index carries is redacted as the rules now do.
//! - A tier of another shape than this build makes (a column, the FTS
//!   tokenizer), or one that cannot be brought in step, is made again from
//!   the live rows: it never keeps a record from opening.
//! - The tier's counts say how many are enriched and superseded.
//!
//! Every name here is synthetic.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::{CuratedBackfillAt, CuratedHit, CuratedReach, SqliteStore, CURATED_ENRICH_KINDS, CURATED_KINDS};
use rusqlite::OptionalExtension;

fn wiki(w: &mut World, project: &ProjectId, slug: &str, title: &str, body: &str) {
    w.ok(w.member(), Command::WikiWrite(WikiWrite { project: Some(project.clone()), slug: slug.into(), title: Some(title.into()), summary: Some("A synthetic page".into()), body: body.into(), ..Default::default() }));
}

fn everything(store: &SqliteStore) -> CuratedReach {
    let projects = store.all::<Project>().unwrap().into_iter().map(|p| (p.id, 0)).collect::<Vec<_>>();
    let boards = projects.iter().map(|(p, since)| (p.clone(), *since, pill_record::ReadGate::open())).collect();
    CuratedReach { workspace: true, member: true, owner: true, projects, boards, thread_role: None, viewer_thread: None, circle: None, walled_contacts: Vec::new() }
}

fn found(store: &SqliteStore, words: &str) -> Vec<CuratedHit> {
    store.curated_search(&everything(store), words, CURATED_KINDS, None, None, 50).unwrap()
}

fn page(store: &SqliteStore, words: &str, slug: &str) -> CuratedHit {
    found(store, words).into_iter().find(|h| h.kind == "wiki" && h.path.as_deref() == Some(slug)).unwrap_or_else(|| panic!("no page {slug} for {words}"))
}

/// Every document of `kinds` the walk names, `page` at a time.
fn walk(store: &SqliteStore, kinds: &[&str], page: u32) -> Vec<String> {
    let mut at: CuratedBackfillAt = None;
    let mut out = Vec::new();
    for _ in 0..1_000 {
        let (docs, next) = store.curated_backfill_ids(kinds, &at, page).unwrap();
        assert!(docs.len() <= page as usize);
        out.extend(docs);
        match next {
            Some(next) => at = Some(next),
            None => return out,
        }
    }
    panic!("the walk never ended");
}

#[test]
fn the_walk_names_each_document_of_the_kinds_asked_once_in_a_stable_order() {
    let mut w = World::new();
    let alpha = w.project("Alpha");
    // A project starts with pages of its own (its fixed `rules` page).
    let pages_before = walk(&w.store, &["wiki"], 1_000).len();
    for n in 0..5 {
        wiki(&mut w, &alpha, &format!("curlew-{n}"), &format!("Curlew note {n}"), "# Curlew\nA count.");
    }
    w.outcome(&alpha, "Curlew count published");
    w.role("Curlew counter", |r| r.text = "Hand curlew tallies here.".into());
    let all = walk(&w.store, CURATED_ENRICH_KINDS, 1_000);
    for page in [1, 2, 3, 7] {
        assert_eq!(walk(&w.store, CURATED_ENRICH_KINDS, page), all, "a page of {page}");
    }
    let mut seen = all.clone();
    seen.sort();
    seen.dedup();
    assert_eq!(seen.len(), all.len(), "each once: {all:?}");
    assert_eq!(all.iter().filter(|d| d.starts_with("wiki:")).count(), pages_before + 5, "{all:?}");
    assert_eq!(all.iter().filter(|d| d.starts_with("outcome:")).count(), 1, "{all:?}");
    assert!(all.iter().all(|d| !d.starts_with("role:")), "only the kinds asked: {all:?}");
    assert!(walk(&w.store, CURATED_KINDS, 2).iter().any(|d| d.starts_with("role:")));
    assert_eq!(walk(&w.store, &["wiki"], 2).len(), pages_before + 5);
}

#[test]
fn a_record_opened_again_keeps_what_an_enrichment_gave_and_brings_back_what_a_write_derives() {
    let dir = std::env::temp_dir().join(format!("pill-curated-reopen-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("record.db");
    let mut w = World::with(SqliteStore::open(&path).unwrap());
    let alpha = w.project("Alpha");
    // A project starts with pages of its own (its fixed `rules` page).
    let pages_before = walk(&w.store, &["wiki"], 1_000).len() as u64;
    wiki(&mut w, &alpha, "dunlin-hosting-old", "Dunlin hosting draft", "# Dunlin\nOn the old rack.");
    w.pass(MINUTE);
    wiki(&mut w, &alpha, "dunlin-hosting", "Dunlin hosting", "# Dunlin\n## Frankfurt rack\nOn the new rack.");
    wiki(&mut w, &alpha, "dunlin-gone", "Dunlin notes to archive", "# Dunlin\nScratch.");
    let old = page(&w.store, "dunlin", "dunlin-hosting-old");
    let new = page(&w.store, "dunlin", "dunlin-hosting");
    let (old_doc, new_doc) = (format!("wiki:{}", old.row_id), format!("wiki:{}", new.row_id));
    // Enriched: an alias, and the older page superseded by it.
    let source = w.store.curated_enrich_source(&new_doc, 8).unwrap().unwrap();
    let done = w.store.curated_apply_enrichment(&new_doc, &source.stamp, &["sandpiper colocation".into()], std::slice::from_ref(&old_doc)).unwrap();
    assert_eq!((done.aliases, done.superseded), (1, 1), "{done:?}");
    let derived = page(&w.store, "dunlin", "dunlin-hosting-old").alias;
    assert!(!derived.trim().is_empty(), "a write derives words of its own");
    drop(w);

    // Indexed by an older build: the older page without the words a write
    // derives now, and a page whose row is gone still in the index.
    let conn = rusqlite::Connection::open(&path).unwrap();
    let fts: i64 = conn.query_row("SELECT fts FROM curated_doc WHERE doc_id = ?1", [&old_doc], |r| r.get(0)).unwrap();
    conn.execute("UPDATE curated_fts SET alias = '' WHERE rowid = ?1", [fts]).unwrap();
    conn.execute("UPDATE r_wiki_page SET archived = 1 WHERE json_extract(body, '$.slug') = 'dunlin-gone'", []).unwrap();
    drop(conn);
    before_state(&path);

    // Opened again: in step with its rows, what its enrichment gave kept.
    let store = SqliteStore::open(&path).unwrap();
    let old = page(&store, "dunlin", "dunlin-hosting-old");
    assert_eq!(old.alias, derived, "what a write derives is back");
    assert_eq!(old.superseded_by.as_deref(), Some(new_doc.as_str()), "the edge is kept");
    let new = page(&store, "sandpiper colocation", "dunlin-hosting");
    assert!(new.alias.contains("sandpiper colocation"), "the enrichment is kept: {}", new.alias);
    assert!(store.curated_enrich_source(&new_doc, 0).unwrap().unwrap().already_enriched);
    assert!(found(&store, "dunlin").iter().all(|h| h.path.as_deref() != Some("dunlin-gone")), "a page no longer in force leaves the index");
    let stats = store.curated_stats().unwrap();
    let wiki_stats = stats.kinds.iter().find(|k| k.kind == "wiki").unwrap();
    assert_eq!((wiki_stats.docs, wiki_stats.enriched, wiki_stats.superseded), (pages_before + 2, 1, 1), "{stats:?}");
    drop(store);
    // Opened once more: nothing changes.
    let store = SqliteStore::open(&path).unwrap();
    assert_eq!(store.curated_stats().unwrap(), stats);
    assert_eq!(page(&store, "dunlin", "dunlin-hosting-old").alias, derived);

    // A refresh (a backfill's) changes nothing either: its words and time
    // are as they were.
    let mut at: CuratedBackfillAt = None;
    let mut refreshed = 0;
    loop {
        let (done, next) = store.curated_refresh(CURATED_KINDS, &at, 1).unwrap();
        refreshed += done;
        match next {
            Some(next) => at = Some(next),
            None => break,
        }
    }
    assert!(refreshed as u64 >= pages_before + 2, "{refreshed}");
    assert_eq!(store.curated_stats().unwrap(), stats, "the same counts after");
    assert_eq!(page(&store, "dunlin", "dunlin-hosting-old").superseded_by.as_deref(), Some(new_doc.as_str()));
    assert_eq!(store.curated_enrich_source(&new_doc, 0).unwrap().unwrap().stamp, source.stamp);
    let _ = std::fs::remove_dir_all(&dir);
}

// ------------------------------------------- a record opened again, whole

/// A folder of its own for a record opened more than once, and its path.
fn record_at(name: &str) -> (std::path::PathBuf, std::path::PathBuf) {
    let dir = std::env::temp_dir().join(format!("pill-curated-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("record.db");
    (dir, path)
}

/// Every document the curated tier holds, byte for byte: its row in
/// `curated_doc` and its words in `curated_fts`, by its id.
fn tier(path: &std::path::Path) -> Vec<(String, String)> {
    let conn = rusqlite::Connection::open(path).unwrap();
    let mut stmt = conn
        .prepare(
            "SELECT d.doc_id, json_array(d.fts, d.kind, d.row_id, d.project_id, d.compartment_id, d.thread_id, d.contact_id, d.role_id, \
             d.audience, d.path, d.at, d.title, d.superseded_by, d.answered_by, f.title, f.heading, f.body, hex(f.alias)) \
             FROM curated_doc d LEFT JOIN curated_fts f ON f.rowid = d.fts ORDER BY d.doc_id",
        )
        .unwrap();
    let rows = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?))).unwrap().collect::<Result<Vec<_>, _>>().unwrap();
    rows
}

/// One column of one document, as the curated tier holds it.
fn doc_column(path: &std::path::Path, doc_id: &str, column: &str) -> Option<String> {
    let conn = rusqlite::Connection::open(path).unwrap();
    conn.query_row(&format!("SELECT {column} FROM curated_doc WHERE doc_id = ?1"), [doc_id], |r| r.get::<_, Option<String>>(0)).optional().unwrap().flatten()
}

/// A document's whole `alias`, marks and all.
fn stored_alias(path: &std::path::Path, doc_id: &str) -> String {
    let conn = rusqlite::Connection::open(path).unwrap();
    conn.query_row("SELECT f.alias FROM curated_doc d JOIN curated_fts f ON f.rowid = d.fts WHERE d.doc_id = ?1", [doc_id], |r| r.get(0)).unwrap()
}

/// The SQL the curated tier's objects are kept as.
fn shape(path: &std::path::Path) -> Vec<(String, Option<String>)> {
    let conn = rusqlite::Connection::open(path).unwrap();
    let mut stmt = conn.prepare("SELECT name, sql FROM sqlite_master WHERE name IN ('curated_doc', 'curated_doc_scope', 'curated_fts') ORDER BY name").unwrap();
    let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).unwrap().collect::<Result<Vec<_>, _>>().unwrap();
    rows
}

/// A record as a build before `curated_state` leaves it: with no word of
/// whether its index is in step, so it is checked when next opened. (What
/// an open does where the record does say so is `curated_in_step.rs`'s.)
fn before_state(path: &std::path::Path) {
    raw(path, "DROP TABLE curated_state");
}

fn raw(path: &std::path::Path, sql: &str) {
    rusqlite::Connection::open(path).unwrap().execute_batch(sql).unwrap();
}

fn text_part(id: &str, question: &str) -> NewPart {
    let mut part: NewPart = serde_json::from_value(PartKind::Text.example()).expect("an example is a part");
    part.id = Some(id.into());
    if let PartSpec::Text { question: asked, .. } = &mut part.spec {
        *asked = question.into();
    }
    part
}

/// An ask raised in `thread` and answered by the member: its id.
fn answered_ask(w: &mut World, thread: &ThreadId, title: &str, said: &str) -> AskId {
    let raise = Command::AskRaise(AskRaise {
        deliverables: Vec::new(),
        retention_sources: Default::default(),
        kept_media: Vec::new(),
        project: None,
        id: None,
        item: None,
        thread: Some(thread.clone()),
        to: None,
        title: title.into(),
        attachments: Vec::new(),
        blocking: false,
        gate: None,
        gates: Vec::new(),
        parts: vec![text_part("p1", title)],
        together: false,
        brief: Brief { context: format!("About {title}"), ..Default::default() },
        blocks: Vec::new(),
    });
    let ask: AskId = made(&w.ok(w.member(), raise));
    w.ok(w.member(), Command::AskAnswer(AskAnswer { retention_sources: Default::default(), note_files: Vec::new(), note_stored: Vec::new(), note_refs: Vec::new(), kept_files: Vec::new(), ask: ask.clone(), part: "p1".into(), value: AnswerValue::Text { text: said.into() }, through: "web".into(), note: String::new(), expect_rev: None }));
    ask
}

fn rule(w: &mut World, project: &ProjectId, text: &str) -> RuleId {
    let origin = Origin { member: w.owner.clone(), words: text.into(), at: w.now, said_in: None, thread: None };
    made(&w.ok(
        w.member(),
        Command::RuleAdd(RuleAdd { id: None, scope: Scope::Project { project: project.clone() }, role: None, text: text.into(), origin: Some(origin), kind: RuleKind::Way, private: false, answers: Vec::new(), replaces: Vec::new() }),
    ))
}

/// `older` marked superseded by `newer`, and `newer` given `alias`, as an
/// enrichment does.
fn enrich(store: &SqliteStore, newer: &str, alias: &str, older: &[String]) {
    let source = store.curated_enrich_source(newer, 8).unwrap().unwrap();
    let done = store.curated_apply_enrichment(newer, &source.stamp, &[alias.into()], older).unwrap();
    assert_eq!((done.aliases, done.superseded), (1, older.len()), "{done:?}");
}

fn wiki_doc(store: &SqliteStore, words: &str, slug: &str) -> String {
    format!("wiki:{}", page(store, words, slug).row_id)
}

#[test]
fn a_record_opened_again_unchanged_keeps_every_kind_byte_for_byte() {
    let (dir, path) = record_at("unchanged");
    let mut w = World::with(SqliteStore::open(&path).unwrap());
    let alpha = w.project("Alpha");
    let talk = w.discussion(&alpha, "Talk");
    let worker = w.thread(Some(&alpha), "Worker");
    rule(&mut w, &alpha, "Ruff counts are kept on the cloud sandbox only.");
    answered_ask(&mut w, &talk, "Which ruff hide do we use?", "The north hide.");
    wiki(&mut w, &alpha, "ruff-guide", "Ruff guide", "# Ruff\n## Counting\nCount at dawn.");
    w.pass(MINUTE);
    wiki(&mut w, &alpha, "ruff-guide-2", "Ruff guide, second", "# Ruff\nThe newer guide.");
    w.outcome(&alpha, "Ruff survey published");
    w.role("Ruff counter", |r| r.text = "Hand every ruff tally here.".into());
    w.ok(World::agent(&worker), Command::BoardPost(BoardPostArgs { channel: Some("surveys/ruff".into()), body: "Ruff survey moved to Thursday".into(), ..BoardPostArgs::default() }));
    // A decision its Discussion settled, then one that supersedes it (Wave
    // HM-5): both indexed, the older naming its successor.
    let first = w.ok(w.member(), Command::DecisionRecord(DecisionRecord { project: Some(alpha.clone()), title: "Ruff hide".into(), statement: "Count ruffs from the north hide".into(), thread: Some(talk.clone()), ..Default::default() }));
    let Output::Decision { id: north, .. } = first.output else { panic!("{:?}", first.output) };
    w.ok(w.member(), Command::DecisionRecord(DecisionRecord { project: Some(alpha.clone()), title: "Ruff hide".into(), statement: "Count ruffs from the south hide".into(), supersedes: Some(north), ..Default::default() }));
    // A shared assistant note (Assistant Hive Mind S1), then one in its
    // place: both indexed, the older naming its successor.
    let note = |title: &str, supersedes: Option<AssistantNoteId>| Command::AssistantNoteWrite(AssistantNoteWrite { scope: AssistantNoteScope::TrustedCircle, title: title.into(), body: format!("{title} at the hide."), supersedes, ..Default::default() });
    let first = w.ok(w.member(), note("Ruff walk Sunday", None));
    let Output::AssistantNote { id: walk, .. } = first.output else { panic!("{:?}", first.output) };
    w.ok(w.member(), note("Ruff walk Saturday", Some(walk)));
    let (older, newer) = (wiki_doc(&w.store, "ruff", "ruff-guide"), wiki_doc(&w.store, "ruff", "ruff-guide-2"));
    enrich(&w.store, &newer, "reeve tally", std::slice::from_ref(&older));
    drop(w);

    let before = tier(&path);
    for kind in CURATED_KINDS {
        assert!(before.iter().any(|(id, _)| id.starts_with(&format!("{kind}:"))), "a {kind} is indexed: {before:?}");
    }
    for _ in 0..2 {
        drop(SqliteStore::open(&path).unwrap());
        assert_eq!(tier(&path), before, "opened again, nothing in the tier changes");
        // And so every time where each document is checked.
        before_state(&path);
        drop(SqliteStore::open(&path).unwrap());
        assert_eq!(tier(&path), before, "checked, nothing in the tier changes");
    }
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn a_record_opened_again_takes_out_what_supersedes_nothing_now_and_derives_its_walls_again() {
    let (dir, path) = record_at("walls");
    let mut w = World::with(SqliteStore::open(&path).unwrap());
    let alpha = w.project("Alpha");
    let beta = w.project("Beta");
    // Two pages each superseded by a newer one: one newer page archived
    // (no longer in force), the other's row gone.
    wiki(&mut w, &alpha, "stint-old", "Stint draft", "# Stint\nThe old count.");
    wiki(&mut w, &alpha, "knot-old", "Knot draft", "# Knot\nThe old count.");
    w.pass(MINUTE);
    wiki(&mut w, &alpha, "stint-new", "Stint count", "# Stint\nThe new count.");
    wiki(&mut w, &alpha, "knot-new", "Knot count", "# Knot\nThe new count.");
    let (stint_old, stint_new) = (wiki_doc(&w.store, "stint", "stint-old"), wiki_doc(&w.store, "stint", "stint-new"));
    let (knot_old, knot_new) = (wiki_doc(&w.store, "knot", "knot-old"), wiki_doc(&w.store, "knot", "knot-new"));
    enrich(&w.store, &stint_new, "little stint tally", std::slice::from_ref(&stint_old));
    enrich(&w.store, &knot_new, "red knot tally", std::slice::from_ref(&knot_old));
    // An answered ask in a thread whose row the record will lose.
    let talk = w.discussion(&alpha, "Sanderling talk");
    let ask = answered_ask(&mut w, &talk, "Which sanderling beach do we count?", "The west beach.");
    let ask_doc = format!("ask:{ask}");
    assert!(doc_column(&path, &ask_doc, "audience").is_some_and(|a| a != "contact"), "the member's own ask, while its thread is there");
    // An answered ask in a thread of work that will be removed (its row
    // kept, as a thread's removal leaves it).
    let removed_talk = w.discussion(&alpha, "Whimbrel talk");
    let removed_ask = answered_ask(&mut w, &removed_talk, "Which whimbrel marsh do we count?", "The east marsh.");
    let removed_doc = format!("ask:{removed_ask}");
    assert_eq!(doc_column(&path, &removed_doc, "audience").as_deref(), Some("project"), "a thread of work's ask, while its thread is there");
    // A page of a project about to be sealed away, enriched.
    wiki(&mut w, &beta, "turnstone", "Turnstone roost", "# Turnstone\nThe roost count.");
    let turnstone = wiki_doc(&w.store, "turnstone", "turnstone");
    enrich(&w.store, &turnstone, "ruddy turnstone roost", &[]);
    let sealed: CompartmentId = made(&w.ok(w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: "Sealed".into(), sealed: true })));
    w.ok(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: beta.clone(), compartment: Some(sealed.clone()) }));
    drop(w);

    // Changed under the index, as a build that did not keep it in step
    // would leave it.
    raw(
        &path,
        &format!(
            "UPDATE r_wiki_page SET archived = 1 WHERE json_extract(body, '$.slug') = 'stint-new';
             UPDATE r_wiki_page SET gone = 1 WHERE json_extract(body, '$.slug') = 'knot-new';
             DELETE FROM r_thread WHERE id = '{talk}';
             UPDATE r_thread SET gone = 1 WHERE id = '{removed_talk}';
             UPDATE curated_doc SET audience = 'contact' WHERE doc_id = '{removed_doc}';"
        ),
    );
    before_state(&path);
    assert_eq!(doc_column(&path, &removed_doc, "audience").as_deref(), Some("contact"), "the premise: a stale wall under the index");
    assert_eq!(doc_column(&path, &stint_old, "superseded_by").as_deref(), Some(stint_new.as_str()));
    assert_eq!(doc_column(&path, &knot_old, "superseded_by").as_deref(), Some(knot_new.as_str()));

    let store = SqliteStore::open(&path).unwrap();
    // What supersedes nothing now is out, and so is every edge into it.
    for (older, newer) in [(&stint_old, &stint_new), (&knot_old, &knot_new)] {
        assert_eq!(doc_column(&path, newer, "doc_id"), None, "{newer} left the index");
        assert_eq!(doc_column(&path, older, "doc_id").as_deref(), Some(older.as_str()), "{older} is still there");
        assert_eq!(doc_column(&path, older, "superseded_by"), None, "{older} is superseded by nothing now");
    }
    // An answered ask of a thread the record never had (no row at all,
    // not a removed one) tells nothing of whose it was: a contact's, never
    // recalled.
    assert_eq!(doc_column(&path, &ask_doc, "audience").as_deref(), Some("contact"));
    assert!(found(&store, "sanderling").iter().all(|h| h.kind != "ask"), "never given once the record has no row for its thread");
    // A removed thread is judged by its row as it was left: its ask keeps
    // its project's wall, derived again over a stale one, and is still
    // recalled.
    assert_eq!(doc_column(&path, &removed_doc, "audience").as_deref(), Some("project"));
    let whimbrel = found(&store, "whimbrel").into_iter().find(|h| h.kind == "ask").expect("a removed thread of work's ask is still recalled");
    assert_eq!(
        (whimbrel.row_id.as_str(), whimbrel.audience.as_str(), whimbrel.project.as_ref(), whimbrel.thread.as_ref()),
        (removed_ask.as_str(), "project", Some(&alpha), Some(&removed_talk)),
        "derived through the removed thread's kept row: {whimbrel:?}"
    );
    // A project sealed away: its page in its compartment now, its
    // enrichment kept.
    assert_eq!(doc_column(&path, &turnstone, "compartment_id").as_deref(), Some(sealed.to_string().as_str()));
    assert!(stored_alias(&path, &turnstone).contains("ruddy turnstone roost"), "the enrichment is kept: {:?}", stored_alias(&path, &turnstone));
    drop(store);
    // Opened once more: in step, so nothing changes.
    let settled = tier(&path);
    drop(SqliteStore::open(&path).unwrap());
    assert_eq!(tier(&path), settled);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn a_record_opened_again_redacts_what_the_index_carries_as_the_rules_now_redact() {
    let (dir, path) = record_at("redact");
    let mut w = World::with(SqliteStore::open(&path).unwrap());
    let alpha = w.project("Alpha");
    wiki(&mut w, &alpha, "plover-roost", "Plover roost", "# Plover\nThe roost count.");
    wiki(&mut w, &alpha, "avocet-roost", "Avocet roost", "# Avocet\nThe roost count.");
    let (plover, avocet) = (wiki_doc(&w.store, "plover", "plover-roost"), wiki_doc(&w.store, "avocet", "avocet-roost"));
    enrich(&w.store, &plover, "ringed plover roost", &[]);
    drop(w);

    // As a build whose redaction let these through left them: a name the
    // page went by and an enrichment's phrase holding a secret, and a
    // title it was indexed under holding one.
    let alias = stored_alias(&path, &plover);
    let det = alias.split('\u{1D}').next().unwrap().to_owned();
    let leaked = format!("{det}\u{1D}Plover draft sk-ant-api03-AbCdEfGhIjKlMnOpQrStUv\u{1F}ringed plover roost\nroost password: hunter22");
    let conn = rusqlite::Connection::open(&path).unwrap();
    conn.execute("UPDATE curated_fts SET alias = ?2 WHERE rowid = (SELECT fts FROM curated_doc WHERE doc_id = ?1)", rusqlite::params![plover, leaked]).unwrap();
    conn.execute("UPDATE curated_doc SET title = 'Avocet token sk-ant-api03-ZyXwVuTsRqPoNmLkJiHg' WHERE doc_id = ?1", [&avocet]).unwrap();
    drop(conn);
    before_state(&path);

    let store = SqliteStore::open(&path).unwrap();
    for doc in [&plover, &avocet] {
        let alias = stored_alias(&path, doc);
        for secret in ["sk-ant-api03", "hunter22"] {
            assert!(!alias.contains(secret), "{secret} is still in {doc}'s alias: {alias:?}");
        }
    }
    let alias = stored_alias(&path, &plover);
    assert!(alias.contains("Plover draft") && alias.contains("ringed plover roost"), "what it carries is kept, redacted: {alias:?}");
    assert!(stored_alias(&path, &avocet).contains("Avocet token"), "the name it was indexed under is one it went by");
    assert!(found(&store, "hunter22").is_empty() && found(&store, "AbCdEfGhIjKlMnOpQrStUv").is_empty());
    drop(store);
    // Redacted once is redacted: opened again, nothing changes.
    let settled = tier(&path);
    drop(SqliteStore::open(&path).unwrap());
    assert_eq!(tier(&path), settled);
    let _ = std::fs::remove_dir_all(&dir);
}

// ------------------------------------- a tier of another shape, or damaged

/// A record with two pages, the newer enriched; its path, the folder, the
/// tier's shape as this build makes it and the older page's document.
fn shaped(name: &str) -> (std::path::PathBuf, std::path::PathBuf, Vec<(String, Option<String>)>, String) {
    let (dir, path) = record_at(name);
    let mut w = World::with(SqliteStore::open(&path).unwrap());
    let alpha = w.project("Alpha");
    wiki(&mut w, &alpha, "whimbrel-old", "Whimbrel draft", "# Whimbrel\nThe old count.");
    w.pass(MINUTE);
    wiki(&mut w, &alpha, "whimbrel", "Whimbrel count", "# Whimbrel\nThe new count.");
    let old = wiki_doc(&w.store, "whimbrel", "whimbrel-old");
    let new = wiki_doc(&w.store, "whimbrel", "whimbrel");
    enrich(&w.store, &new, "curlew cousin", std::slice::from_ref(&old));
    drop(w);
    let built = shape(&path);
    assert_eq!(built.len(), 3, "{built:?}");
    (dir, path, built, old)
}

#[test]
fn a_curated_tier_of_an_older_shape_is_made_again_when_the_record_is_opened() {
    let (dir, path, built, _) = shaped("stale-shape");
    // An older build's table: no `answered_by`.
    raw(&path, "ALTER TABLE curated_doc DROP COLUMN answered_by;");
    assert_ne!(shape(&path), built);

    let store = SqliteStore::open(&path).expect("a derived index never keeps a record from opening");
    assert_eq!(shape(&path), built, "made again in this build's shape");
    assert_eq!(found(&store, "whimbrel").iter().filter(|h| h.kind == "wiki").count(), 2, "filled from the live rows");
    drop(store);
    let settled = tier(&path);
    drop(SqliteStore::open(&path).unwrap());
    assert_eq!(tier(&path), settled, "made once: opened again, kept");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn a_curated_fts_of_another_tokenizer_is_made_again_when_the_record_is_opened() {
    let (dir, path, built, _) = shaped("fts-shape");
    raw(&path, "DROP TABLE curated_fts; CREATE VIRTUAL TABLE curated_fts USING fts5 (title, heading, body, alias, tokenize = 'ascii');");
    assert_ne!(shape(&path), built);

    let store = SqliteStore::open(&path).unwrap();
    assert_eq!(shape(&path), built);
    let fts = built.iter().find(|(name, _)| name == "curated_fts").and_then(|(_, sql)| sql.clone()).unwrap();
    assert!(fts.contains("unicode61"), "{fts}");
    assert_eq!(found(&store, "whimbrel").iter().filter(|h| h.kind == "wiki").count(), 2, "every page is found again");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn a_curated_tier_that_cannot_be_brought_in_step_is_rolled_back_and_made_again() {
    let (dir, path, built, old) = shaped("broken");
    // The shape is this build's, but nothing indexed may be taken out (a
    // trigger an older build left), and one document is stale, so
    // bringing it in step fails in SQL. The record still says it is in
    // step: the trigger alone has it checked.
    raw(
        &path,
        &format!(
            "CREATE TRIGGER curated_doc_stuck BEFORE DELETE ON curated_doc BEGIN SELECT RAISE(ABORT, 'stuck'); END;
             UPDATE curated_fts SET alias = '' WHERE rowid = (SELECT fts FROM curated_doc WHERE doc_id = '{old}');"
        ),
    );
    assert_eq!(shape(&path), built);

    let store = SqliteStore::open(&path).expect("a derived index never keeps a record from opening");
    let conn = rusqlite::Connection::open(&path).unwrap();
    let triggers: i64 = conn.query_row("SELECT count(*) FROM sqlite_master WHERE type = 'trigger' AND name = 'curated_doc_stuck'", [], |r| r.get(0)).unwrap();
    assert_eq!(triggers, 0, "made again from nothing");
    assert_eq!(shape(&path), built);
    assert!(!stored_alias(&path, &old).trim().is_empty(), "the stale document's words are back");
    assert_eq!(found(&store, "whimbrel").iter().filter(|h| h.kind == "wiki").count(), 2);
    let _ = std::fs::remove_dir_all(&dir);
}
