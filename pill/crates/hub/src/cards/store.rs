//! Where the hub keeps its cards: `<data>/cards/cards.db`, and the bytes
//! they serve under `<data>/cards/blobs/`, by their SHA-256.
//!
//! A card's files are copied in when it is made or changed (an
//! attachment's bytes, a deliverable's revision, the picture its link
//! preview shows), so a card keeps working after the hub prunes what it
//! made for threads, and nothing a card serves is read from anywhere a
//! request could steer. A revoked card's files are let go at once; a blob
//! no card names is removed later by [`Store::sweep`], off the write path.
//!
//! Every write is checked ([`Store::put_checked`]):
//!
//! - **Version CAS.** A change names the version it read; another write in
//!   between refuses it ([`PutError::Conflict`]), so no field is lost.
//! - **Latches.** A revoked card stays revoked (its first `revoked_at`
//!   kept) and its password epoch never goes down, whatever a later write
//!   carries: an unlock cookie a revoke or a new password ended never
//!   opens the card again.
//! - **Approvals.** The approval asks the gate raised are kept here
//!   (`card_approval`) with a digest of the terms they asked about, and
//!   the hash of the password the member set while approving, if any (let
//!   go once spent); one is
//!   used in the same transaction as the card it opens, so a restart never
//!   replays one and a refused write never spends one. One asked about a
//!   card there is already names it (`card`), so *Keep in-app only* takes
//!   that card's link down as it is answered (`cards::kept_in_app`). One
//!   whose yes let a link out keeps when he gave it (`opened_at`), so that
//!   yes taken back, or changed to a *Decline*, takes the link down with it.
//!   One about a card still to be made keeps a digest of that card's content
//!   (`content`), so another new card of the same title is not taken for it;
//!   and one whose *Always* was carried out keeps which answer said it
//!   (`always_given`), so an *Always* pressed again later, which turned
//!   nothing on, is not taken for one that did. One not used is held to the
//!   link the member was asked about: a write that puts its card's link out,
//!   moves its end later, or gives it a password of his, spends every other
//!   about that card ([`Store::put_ending`]); so does the member's own
//!   change in the app that moves its end sooner, or hides its preview
//!   ([`Word::by_member`]).
//! - **The member's last word on a card** (`card_word`): *kept*, once an
//!   answer kept it in Pill, till it is public again; or *shared*, as the
//!   member put its link out in the app or said yes to it, at the time he
//!   said so ([`Word::yes_at`]), never when the agent took it up: that is
//!   what tells a yes given after *Keep in-app only* from the one it
//!   replaced. One kept is never put out by blanket approval, and what
//!   else was asked about it opens nothing; where the hub carries that out
//!   from the answer itself, what was asked by the time he said so
//!   ([`Word::kept_at`], [`Store::say_kept`]).
//! - **Room, hub-wide.** The blobs cards name take at most
//!   [`Store::blobs_most`] together, each blob counted once however many
//!   cards name it. A write that would grow them past it first lets go of
//!   the files of expired cards, the longest unchanged first (an expired
//!   card serves nothing); if that is not room enough it is refused and
//!   changes nothing. A live card's files are never let go: links people
//!   have keep working. A card whose files were let go is never written
//!   again but to revoke it (`card_released`): it would come back without
//!   them.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use pill_proto::cards::{Card, CardOgMode, CardStatus, CardVisibility};
use pill_proto::{AskId, CardId, Millis, ProjectId, ThreadId};
use rusqlite::{params, Connection, ErrorCode, OptionalExtension, Transaction, TransactionBehavior};
use sha2::{Digest, Sha256};

use crate::clock::{Clock, SystemClock};

/// One file a card serves.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CardFile {
    /// What the card calls it: `og` (its preview picture), `index`,
    /// `source` or `asset:<path>`.
    pub name: String,
    pub sha256: String,
    pub mime: String,
    pub size: u64,
}

/// A blob no card names is removed once it is this old: one kept a moment
/// ago for a card not written yet is never taken from under it.
pub const SWEEP_AFTER: std::time::Duration = std::time::Duration::from_secs(600);

/// The most bytes the blobs cards name take together, hub-wide, unless
/// the hub is told otherwise (`PILL_CARDS_BLOBS_MIB`).
pub const BLOBS_MOST_DEFAULT: u64 = 2 << 30;

/// What one write has kept for its card so far ([`Store::keep_for`]): the
/// blobs, and the bytes of those no card that stays names, so a card's
/// files are held to the room together, not each alone.
#[derive(Debug, Default)]
pub struct Pending {
    shas: std::collections::HashSet<String>,
    bytes: u64,
}

/// The link's terms an approval ask asked about, as the app shows them
/// (`cards.approval`): the hub's own, whatever the ask's words say since.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct AskedTerms {
    /// The card's title and kind, as the hub drew it.
    pub title: String,
    pub kind: String,
    /// None: the link never ends.
    pub expires_in_days: Option<i64>,
    /// Whose password the link has as asked; none: it has none.
    pub password: Option<PasswordBy>,
    /// It takes the member's own password off, or puts another in its place.
    #[serde(default)]
    pub replaces_yours: bool,
    pub preview_hidden: bool,
    /// The card's link was out, and live, as this was asked: a no leaves it
    /// out as it is, and only keeping the card in Pill takes it down.
    #[serde(default)]
    pub already_public: bool,
    /// The link keeps the end its card has: the days asked are only what
    /// was left of it then.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub keeps_expiry: bool,
}

pub use pill_proto::cards::PasswordBy;

/// A password the member set while approving a link (`cards.approve`), as
/// kept beside the approval until it is spent.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ApprovedPassword {
    /// Its Argon2id hash.
    pub hash: String,
    /// The id of the `ask.answer` it goes with, chosen before that answer
    /// was sent: it is the link's only while the share's answer is the one
    /// that command gave. An answer taken back, or never given, leaves a
    /// password no later answer matches.
    pub command: String,
}

/// An approval ask the gate raised, as kept.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Approval {
    pub ask: AskId,
    pub thread: ThreadId,
    /// SHA-256 of the terms it asked about (`cards::terms_digest`).
    pub terms: String,
    /// The card it opened, once used.
    pub used_by: Option<CardId>,
    /// Spent as its ask was over (declined a while ago, or withdrawn), not
    /// by a card it opened ([`Store::retire_approval`]).
    pub retired: bool,
    /// When the member gave the yes it let a link out on. None for one
    /// that opened nothing: not used, retired, or spent with another.
    pub opened_at: Option<Millis>,
    pub created_at: Millis,
    pub password: Option<ApprovedPassword>,
    /// None on one kept before they were.
    pub asked: Option<AskedTerms>,
    /// Of a card still to be made: the digest of its content. None on one
    /// about a card there is already, and on one kept before these were.
    pub content: Option<String>,
}

/// An approval of the same thread and terms as another, not spent.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Waiting {
    pub ask: AskId,
    /// [`Approval::content`].
    pub content: Option<String>,
}

/// What of the member's a write of a card goes on ([`Store::put_over`]).
#[derive(Clone, Copy, Debug, Default)]
pub struct Word<'a> {
    /// The approval ask it uses, spent in the same transaction.
    pub approval: Option<&'a AskId>,
    /// `approval` may be spent already: its answer was changed since.
    pub again: bool,
    /// When he said yes to the link this leaves out: by that approval's
    /// answer, in his own turn, or in the app. None where blanket approval
    /// opened it.
    pub yes_at: Option<Millis>,
    /// When he said to keep the card this takes into Pill there: only what
    /// was asked about it by then is spent with `approval`. None: as this is
    /// written, and all of it is.
    pub kept_at: Option<Millis>,
    /// Approvals whose asks were withdrawn as the link opened without them,
    /// spent with it. One spent already is no fault: another card of the
    /// same terms took it.
    pub over: &'a [AskId],
    /// The member's own change, made in the app: an end it moves sooner, or
    /// a preview it hides, is the member's newest word on it, which no older
    /// yes undoes. Never so of an agent's change, whatever yes it goes on.
    pub by_member: bool,
}

/// A card sent as a native app card on a line (PC-4): where, to whom,
/// the provider's id of its first message (what an update names) and the
/// version it shows now.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CardSend {
    pub card: CardId,
    pub channel: String,
    /// The address's kind (`phone`, `email`, `group_id`) and the address.
    pub kind: String,
    pub address: String,
    pub provider_id: String,
    pub version: u32,
    pub at: Millis,
}

/// The most native sends of one card kept for live updates: the newest.
pub const CARD_SENDS_MOST: usize = 64;

/// Why a checked write was refused.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PutError {
    /// The card changed since it was read: read it again.
    Conflict,
    /// The approval named was used already (or is not one the gate raised).
    ApprovalUsed,
    /// The hub's room for cards' files is full, expired cards' let go.
    Full { used: u64, most: u64 },
    /// The card's files were let go to make room, after it expired.
    Released,
    /// A card kept in Pill ([`super::blocks::stays`]) was to be public.
    StaysInPill,
    Store(String),
}

impl std::fmt::Display for PutError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            PutError::Conflict => f.write_str("the card changed meanwhile: read it again and retry"),
            PutError::ApprovalUsed => f.write_str("that approval was used for a card already: an approval opens one card"),
            PutError::Full { used, most } => f.write_str(&full_words(*used, *most)),
            PutError::Released => f.write_str("this card expired and its files were let go to make room for newer cards: make a new card"),
            PutError::StaysInPill => f.write_str(super::blocks::STAYS_FOR_MEMBER),
            PutError::Store(why) => f.write_str(why),
        }
    }
}

impl From<rusqlite::Error> for PutError {
    fn from(err: rusqlite::Error) -> PutError {
        PutError::Store(sql(err))
    }
}

pub struct Store {
    conn: Mutex<Connection>,
    blobs: PathBuf,
    /// What says whether a card has expired, for letting go of its files.
    clock: Arc<dyn Clock>,
    blobs_most: AtomicU64,
}

fn sql(err: rusqlite::Error) -> String {
    format!("cards.db: {err}")
}

fn full_words(used: u64, most: u64) -> String {
    let size = crate::attachments::size_words;
    format!(
        "the hub's room for cards' files is full: this would make {} of {}, after letting go of expired cards' files. Revoke cards no longer needed (`card_revoke`) or make this one smaller",
        size(used),
        size(most)
    )
}

/// Whether a card's row (`c`) has expired by `?2`: as [`Card::status`]
/// says, an expiry at or before now. (One revoked keeps no files.) Null for
/// a damaged row, whose expiry is not known: its files stay, and it keeps no
/// other card's from being written.
const EXPIRED: &str = "CASE WHEN json_valid(c.body) THEN json_extract(c.body, '$.expires_at') <= ?2 END";

/// Bytes the blobs cards name take, each blob once.
fn named_bytes(conn: &Connection) -> rusqlite::Result<u64> {
    conn.query_row("SELECT COALESCE(SUM(size), 0) FROM (SELECT MAX(size) AS size FROM card_file GROUP BY sha256)", [], |row| row.get::<_, i64>(0)).map(|n| n.max(0) as u64)
}

/// Lets go of expired cards' files, the longest unchanged first, never
/// `writing`'s, till the blobs named take at most `most`; answers what
/// they take then. Each card let go of is marked (`card_released`).
fn let_go_expired(conn: &Connection, writing: &CardId, mut total: u64, most: u64, now: Millis) -> rusqlite::Result<u64> {
    let expired: Vec<String> = {
        let mut stmt = conn.prepare(&format!(
            "SELECT c.id FROM card c WHERE c.id <> ?1 AND {EXPIRED} AND EXISTS (SELECT 1 FROM card_file f WHERE f.card = c.id) ORDER BY c.updated_at ASC, c.id ASC"
        ))?;
        let rows = stmt.query_map(params![writing.as_str(), now], |row| row.get::<_, String>(0))?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    for card in expired {
        if total <= most {
            break;
        }
        let held: std::collections::BTreeMap<String, i64> = {
            let mut stmt = conn.prepare("SELECT sha256, MAX(size) FROM card_file WHERE card = ?1 GROUP BY sha256")?;
            let rows = stmt.query_map([card.as_str()], |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)))?;
            rows.collect::<rusqlite::Result<_>>()?
        };
        conn.execute("DELETE FROM card_file WHERE card = ?1", [card.as_str()])?;
        conn.execute("INSERT OR IGNORE INTO card_released (card, at) VALUES (?1, ?2)", params![card.as_str(), now])?;
        for (sha, size) in held {
            let still: bool = conn.query_row("SELECT EXISTS (SELECT 1 FROM card_file WHERE sha256 = ?1)", [sha.as_str()], |row| row.get(0))?;
            if !still {
                total = total.saturating_sub(size.max(0) as u64);
            }
        }
    }
    Ok(total)
}

/// How long a connection waits for another's write: opening the store, all
/// its waits together; once open, each write.
const OPEN_WAIT: Duration = Duration::from_secs(15);
/// How long [`write_ahead`] leaves between two tries.
const WRITE_AHEAD_AGAIN: Duration = Duration::from_millis(5);

/// Has `conn` wait for another's lock no later than `until`.
fn wait_until(conn: &Connection, until: Instant) -> rusqlite::Result<()> {
    conn.busy_timeout(until.saturating_duration_since(Instant::now()))
}

/// Puts the store in WAL mode. A new file is changed to it by a read turned
/// into a write, which SQLite refuses at once when another opening the file
/// is doing the same, whatever the busy timeout: so it is tried again here,
/// till `until`, no try waiting past it. One already in WAL mode is only
/// read.
fn write_ahead(conn: &Connection, until: Instant) -> rusqlite::Result<()> {
    loop {
        wait_until(conn, until)?;
        match conn.execute_batch("PRAGMA journal_mode = WAL") {
            Err(err) if err.sqlite_error_code() == Some(ErrorCode::DatabaseBusy) && Instant::now() < until => std::thread::sleep(WRITE_AHEAD_AGAIN),
            done => return done,
        }
    }
}

/// The store's tables and indexes, each made if it is not there.
const MADE: &str = "CREATE TABLE IF NOT EXISTS card (
    id TEXT PRIMARY KEY,
    token TEXT NOT NULL UNIQUE,
    project TEXT,
    thread TEXT,
    updated_at INTEGER NOT NULL,
    body TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS card_project ON card (project, updated_at);
CREATE INDEX IF NOT EXISTS card_thread ON card (thread, updated_at);
CREATE TABLE IF NOT EXISTS card_file (
    card TEXT NOT NULL,
    name TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    PRIMARY KEY (card, name)
);
CREATE INDEX IF NOT EXISTS card_file_sha ON card_file (sha256);
CREATE TABLE IF NOT EXISTS card_approval (
    ask TEXT PRIMARY KEY,
    thread TEXT NOT NULL,
    terms_sha256 TEXT NOT NULL,
    used_by TEXT,
    created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS card_released (
    card TEXT PRIMARY KEY,
    at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS card_send (
    card TEXT NOT NULL,
    channel TEXT NOT NULL,
    kind TEXT NOT NULL,
    address TEXT NOT NULL,
    provider_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (card, channel, provider_id)
);
CREATE INDEX IF NOT EXISTS card_send_channel ON card_send (channel);
CREATE TABLE IF NOT EXISTS card_word (
    card TEXT PRIMARY KEY,
    word TEXT NOT NULL,
    at INTEGER NOT NULL
);";

/// Whether a store has all that opening it would make, by reading alone:
/// everything [`MADE`] names, and `card_approval`'s later columns.
fn up_to_date(conn: &Connection) -> rusqlite::Result<bool> {
    let mut stmt = conn.prepare("SELECT name FROM sqlite_master")?;
    let has = stmt.query_map([], |row| row.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
    let mut made = MADE.split("IF NOT EXISTS ").skip(1).filter_map(|rest| rest.split_whitespace().next());
    Ok(made.all(|name| has.iter().any(|one| one == name)) && approval_columns_missing(conn)?.is_empty())
}

/// A write of the store, taken as one from its start, so it waits its turn
/// ([`OPEN_WAIT`]). One that reads first and then writes (a deferred
/// transaction) is refused at once, "database is locked", where another
/// connection holds the write or has written since: SQLite never waits while
/// a read is held.
fn writing(conn: &mut Connection) -> rusqlite::Result<Transaction<'_>> {
    conn.transaction_with_behavior(TransactionBehavior::Immediate)
}

/// The columns an older `card_approval` was made without.
fn approval_columns_missing(conn: &Connection) -> rusqlite::Result<Vec<&'static str>> {
    let mut stmt = conn.prepare("SELECT name FROM pragma_table_info('card_approval')")?;
    let has = stmt.query_map([], |row| row.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
    let wanted = ["password_hash TEXT", "password_command TEXT", "asked TEXT", "card TEXT", "retired TEXT", "opened_at INTEGER", "content TEXT", "always_given INTEGER"];
    Ok(wanted.into_iter().filter(|column| !has.iter().any(|name| column.split(' ').next() == Some(name.as_str()))).collect())
}

/// The member's words on a card (`card_word`).
const KEPT: &str = "kept";
const SHARED: &str = "shared";

/// Keeps a word in place of the last; the same one again, at its latest.
fn say(conn: &Connection, card: &CardId, word: &str, at: Millis) -> rusqlite::Result<()> {
    conn.execute("INSERT INTO card_word (card, word, at) VALUES (?1, ?2, ?3) ON CONFLICT (card) DO UPDATE SET at = CASE WHEN word = excluded.word THEN MAX(at, excluded.at) ELSE excluded.at END, word = excluded.word", params![card.as_str(), word, at]).map(|_| ())
}

const SPEND: &str = "UPDATE card_approval SET used_by = ?1, password_hash = NULL, password_command = NULL WHERE used_by IS NULL AND";

/// The member kept `card` in Pill at `at`: said so, and every other approval
/// that asked about it by `asked_by` is spent, answered or not, so none of
/// them puts it out again.
fn keep_in(conn: &Connection, card: &CardId, at: Millis, asked_by: Millis) -> rusqlite::Result<()> {
    say(conn, card, KEPT, at)?;
    conn.execute(&format!("{SPEND} card = ?1 AND created_at <= ?2"), params![card.as_str(), asked_by]).map(|_| ())
}

/// Whether a link's end `after` is later than `before` (none: it never ends).
pub(crate) fn ends_later(before: Option<Millis>, after: Option<Millis>) -> bool {
    before.is_some_and(|old| after.is_none_or(|new| new > old))
}

/// Whether a write of a card puts its link out, or leaves it out for longer.
fn outlasts(before: &Card, after: &Card) -> bool {
    after.visibility == CardVisibility::PublicLink && after.revoked_at.is_none() && (before.visibility != CardVisibility::PublicLink || ends_later(before.expires_at, after.expires_at))
}

/// Whether a card's link is out both before and after a write of it.
fn stays_out(before: &Card, after: &Card) -> bool {
    [before, after].iter().all(|card| card.visibility == CardVisibility::PublicLink && card.revoked_at.is_none())
}

/// Whether a write of a card moves the end of its link, out before and after,
/// sooner.
fn cuts_short(before: &Card, after: &Card) -> bool {
    stays_out(before, after) && ends_later(after.expires_at, before.expires_at)
}

/// Whether a write of a card hides the preview of its link, out before and
/// after, that was shown.
fn hides_preview(before: &Card, after: &Card) -> bool {
    stays_out(before, after) && before.og_mode == CardOgMode::Rich && after.og_mode == CardOgMode::Minimal
}

/// Whether a write of a card gives it a password of the member's: its first,
/// or another in place of the last (each hash has a salt of its own, so the
/// same words set again count too), or the agent's made the member's as it is.
fn sets_his_password(before: &Card, after: &Card) -> bool {
    after.password_by_member && after.password_hash.is_some() && (!before.password_by_member || after.password_hash != before.password_hash)
}

/// The approvals where `cond` holds, oldest first, and who asked each.
fn approvals_about(conn: &Connection, cond: &str, params: impl rusqlite::Params) -> rusqlite::Result<Vec<(AskId, ThreadId)>> {
    let mut stmt = conn.prepare(&format!("SELECT ask, thread FROM card_approval WHERE {cond} ORDER BY created_at, ask"))?;
    let rows = stmt.query_map(params, |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows.iter().filter_map(|(ask, thread)| Some((AskId::parse(ask).ok()?, ThreadId::parse(thread).ok()?))).collect())
}

impl Store {
    /// Opens (or makes) the store under `dir`, on the machine's clock.
    pub fn open(dir: &Path) -> Result<Store, String> {
        Store::open_with(dir, Arc::new(SystemClock))
    }

    /// Opens (or makes) the store under `dir`; `clock` says which cards
    /// have expired.
    pub fn open_with(dir: &Path, clock: Arc<dyn Clock>) -> Result<Store, String> {
        Store::open_within(dir, clock, OPEN_WAIT)
    }

    /// [`Store::open_with`], waiting at most `wait` in all for others
    /// writing to the store.
    fn open_within(dir: &Path, clock: Arc<dyn Clock>, wait: Duration) -> Result<Store, String> {
        let blobs = dir.join("blobs");
        std::fs::create_dir_all(&blobs).map_err(|err| format!("{}: {err}", blobs.display()))?;
        let mut conn = Connection::open(dir.join("cards.db")).map_err(sql)?;
        let until = Instant::now() + wait;
        write_ahead(&conn, until).map_err(sql)?;
        // One with nothing to make is only read, so it waits for no writer.
        // What is missing is looked for again once the write is held:
        // another may have made it meanwhile.
        wait_until(&conn, until).map_err(sql)?;
        if !up_to_date(&conn).map_err(sql)? {
            Store::make(&mut conn, until).map_err(sql)?;
        }
        conn.busy_timeout(OPEN_WAIT).map_err(sql)?;
        Ok(Store { conn: Mutex::new(conn), blobs, clock, blobs_most: AtomicU64::new(BLOBS_MOST_DEFAULT) })
    }

    /// Makes what the store is without, waiting for its write till `until`.
    fn make(conn: &mut Connection, until: Instant) -> rusqlite::Result<()> {
        wait_until(conn, until)?;
        // All of it in one write, waited for once. With each table and index
        // made in a write of its own, several opening one store on a slow
        // disk waited on each other's for longer than the 5 s they had.
        let tx = writing(conn)?;
        tx.execute_batch(MADE)?;
        // Approvals kept before the member could set a password with one, or
        // before they named the card they asked about.
        for column in approval_columns_missing(&tx)? {
            tx.execute_batch(&format!("ALTER TABLE card_approval ADD COLUMN {column}"))?;
        }
        tx.commit()
    }

    /// The most bytes the blobs cards name may take together.
    pub fn blobs_most(&self) -> u64 {
        self.blobs_most.load(Ordering::Relaxed)
    }

    /// Sets [`Store::blobs_most`] (at least one byte).
    pub fn set_blobs_most(&self, most: u64) {
        self.blobs_most.store(most.max(1), Ordering::Relaxed);
    }

    /// Bytes the blobs cards name take now, each blob once.
    pub fn blobs_used(&self) -> Result<u64, String> {
        named_bytes(&self.conn()).map_err(sql)
    }

    /// Whether a card's files were let go to make room.
    pub fn released(&self, id: &CardId) -> Result<bool, String> {
        self.conn().query_row("SELECT EXISTS (SELECT 1 FROM card_released WHERE card = ?1)", [id.as_str()], |row| row.get(0)).map_err(sql)
    }

    fn conn(&self) -> std::sync::MutexGuard<'_, Connection> {
        self.conn.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Keeps a native send of a card (or its newer version), the newest
    /// [`CARD_SENDS_MOST`] of each card alone.
    pub fn record_send(&self, send: &CardSend) -> Result<(), String> {
        let mut conn = self.conn();
        let tx = writing(&mut conn).map_err(sql)?;
        tx.execute(
            "INSERT INTO card_send (card, channel, kind, address, provider_id, version, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT (card, channel, provider_id) DO UPDATE SET version = excluded.version, at = excluded.at",
            params![send.card.as_str(), send.channel, send.kind, send.address, send.provider_id, send.version, send.at],
        )
        .map_err(sql)?;
        tx.execute(
            "DELETE FROM card_send WHERE card = ?1 AND rowid NOT IN (SELECT rowid FROM card_send WHERE card = ?1 ORDER BY at DESC LIMIT ?2)",
            params![send.card.as_str(), CARD_SENDS_MOST as i64],
        )
        .map_err(sql)?;
        tx.commit().map_err(sql)
    }

    /// Forgets a native send its line will never change again (refused for
    /// good): no later update tries it.
    pub fn forget_send(&self, send: &CardSend) -> Result<(), String> {
        self.conn()
            .execute("DELETE FROM card_send WHERE card = ?1 AND channel = ?2 AND provider_id = ?3", params![send.card.as_str(), send.channel, send.provider_id])
            .map(|_| ())
            .map_err(sql)
    }

    /// A card's native sends, newest first.
    pub fn sends(&self, id: &CardId) -> Result<Vec<CardSend>, String> {
        let conn = self.conn();
        let mut stmt = conn.prepare("SELECT channel, kind, address, provider_id, version, at FROM card_send WHERE card = ?1 ORDER BY at DESC").map_err(sql)?;
        let rows = stmt
            .query_map([id.as_str()], |row| {
                Ok(CardSend { card: id.clone(), channel: row.get(0)?, kind: row.get(1)?, address: row.get(2)?, provider_id: row.get(3)?, version: row.get(4)?, at: row.get(5)? })
            })
            .map_err(sql)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(sql)
    }

    /// The cards with a native send on `channel` that shows an older version
    /// than the card has now: what changed, or was turned off, while the
    /// line could not be told. One whose row is damaged is left out till it
    /// is mended.
    pub fn behind(&self, channel: &str) -> Result<Vec<CardId>, String> {
        let conn = self.conn();
        let mut stmt = conn
            .prepare("SELECT DISTINCT s.card FROM card_send s JOIN card c ON c.id = s.card WHERE s.channel = ?1 AND s.version < CASE WHEN json_valid(c.body) THEN json_extract(c.body, '$.version') END ORDER BY s.card")
            .map_err(sql)?;
        let rows = stmt.query_map([channel], |row| row.get::<_, String>(0)).map_err(sql)?.collect::<Result<Vec<_>, _>>().map_err(sql)?;
        Ok(rows.iter().filter_map(|id| CardId::parse(id).ok()).collect())
    }

    /// Keeps a card with no version check (a new card, or a test's): the
    /// latches still hold.
    pub fn put(&self, card: &Card, files: Option<&[CardFile]>) -> Result<(), String> {
        self.put_checked(card, None, files, None).map(|_| ()).map_err(|err| err.to_string())
    }

    /// Keeps a card, new or changed, with exactly `files` (`None`: its
    /// files as they are). `expected`: the version the change was made
    /// from (`None`: no check). `approval`: an approval ask this write
    /// uses, spent in the same transaction; one that leaves the card in
    /// Pill was the member's *Keep in-app only* ([`Store::kept_in`]).
    /// Answers the card as kept (the latches applied).
    pub fn put_checked(&self, card: &Card, expected: Option<u32>, files: Option<&[CardFile]>, approval: Option<&AskId>) -> Result<Card, PutError> {
        self.put_over(card, expected, files, Word { approval, ..Word::default() })
    }

    /// [`Store::put_checked`], on the member's `word`.
    pub fn put_over(&self, card: &Card, expected: Option<u32>, files: Option<&[CardFile]>, word: Word<'_>) -> Result<Card, PutError> {
        self.put_ending(card, expected, files, word).map(|(kept, _)| kept)
    }

    /// [`Store::put_over`], and the approvals it ended, with who asked each.
    /// Where it puts the card's link out, moves its end later, or gives it a
    /// password of the member's, or is the member's own change in the app that
    /// moves its end sooner or hides its preview ([`Word::by_member`]), those
    /// are all others about the card not used yet, answered or not: each was
    /// asked while the link had another end, or another password, which their
    /// terms do not always say, or while it showed the preview he has hidden
    /// since, so none is ever used on this one. An agent's change that moves
    /// the end sooner, or hides the preview, ends none. Spent, never
    /// forgotten: *Keep in-app only* said on one later still takes the link
    /// down.
    pub fn put_ending(&self, card: &Card, expected: Option<u32>, files: Option<&[CardFile]>, word: Word<'_>) -> Result<(Card, Vec<(AskId, ThreadId)>), PutError> {
        // Every way to a public link ends here: the last word on a card that
        // has none, whoever asked and whatever was answered.
        if card.visibility == CardVisibility::PublicLink && super::blocks::stays(&card.payload) {
            return Err(PutError::StaysInPill);
        }
        let mut conn = self.conn();
        let tx = writing(&mut conn)?;
        let before: Option<String> = tx.query_row("SELECT body FROM card WHERE id = ?1", [card.id.as_str()], |row| row.get(0)).optional()?;
        let before = before.and_then(Self::card_of);
        let released: bool = tx.query_row("SELECT EXISTS (SELECT 1 FROM card_released WHERE card = ?1)", [card.id.as_str()], |row| row.get(0))?;
        let mut kept = card.clone();
        if let Some(before) = &before {
            if expected.is_some_and(|v| v != before.version) {
                return Err(PutError::Conflict);
            }
            if before.revoked_at.is_some() {
                kept.revoked_at = before.revoked_at;
            }
            kept.password_epoch = kept.password_epoch.max(before.password_epoch);
            kept.version = kept.version.max(before.version.saturating_add(u32::from(expected.is_some())));
        } else if expected.is_some() {
            return Err(PutError::Conflict);
        }
        // Its files let go, a card is only ever revoked: written again it
        // would come back without them.
        if released && kept.revoked_at.is_none() {
            return Err(PutError::Released);
        }
        let spend = |ask: &AskId| tx.execute(&format!("{SPEND} ask = ?2"), params![kept.id.as_str(), ask.as_str()]);
        if let Some(ask) = word.approval {
            if spend(ask)? != 1 && !word.again {
                return Err(PutError::ApprovalUsed);
            }
        }
        for ask in word.over {
            spend(ask)?;
        }
        if kept.visibility == CardVisibility::PublicLink {
            tx.execute("DELETE FROM card_word WHERE card = ?1 AND word = ?2", params![kept.id.as_str(), KEPT])?;
            if let Some(at) = word.yes_at {
                say(&tx, &kept.id, SHARED, at)?;
                if let Some(ask) = word.approval {
                    tx.execute("UPDATE card_approval SET opened_at = ?1 WHERE ask = ?2", params![at, ask.as_str()])?;
                }
            }
        } else if word.approval.is_some() {
            let (at, asked_by) = word.kept_at.map_or((kept.updated_at, Millis::MAX), |at| (at, at));
            keep_in(&tx, &kept.id, at, asked_by)?;
        }
        let mut ended = Vec::new();
        if before.as_ref().is_some_and(|before| outlasts(before, &kept) || sets_his_password(before, &kept) || (word.by_member && (cuts_short(before, &kept) || hides_preview(before, &kept)))) {
            ended = approvals_about(&tx, "card = ?1 AND used_by IS NULL", [kept.id.as_str()])?;
            tx.execute(&format!("{SPEND} card = ?1"), [kept.id.as_str()])?;
        }
        let body = serde_json::to_string(&kept).map_err(|err| PutError::Store(err.to_string()))?;
        tx.execute(
            "INSERT INTO card (id, token, project, thread, updated_at, body) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(id) DO UPDATE SET token = excluded.token, project = excluded.project, thread = excluded.thread, updated_at = excluded.updated_at, body = excluded.body",
            params![kept.id.as_str(), kept.token, kept.project.as_ref().map(|p| p.as_str().to_owned()), kept.thread.as_ref().map(|t| t.as_str().to_owned()), kept.updated_at, body],
        )?;
        // A revoked card keeps no files.
        let files: Option<&[CardFile]> = if kept.revoked_at.is_some() { Some(&[]) } else { files };
        if let Some(files) = files {
            let used_before = named_bytes(&tx)?;
            tx.execute("DELETE FROM card_file WHERE card = ?1", [kept.id.as_str()])?;
            for file in files {
                tx.execute(
                    "INSERT OR REPLACE INTO card_file (card, name, sha256, mime, size) VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![kept.id.as_str(), file.name, file.sha256, file.mime, file.size as i64],
                )?;
            }
            // Held to the hub's room only where this write grows what is
            // kept: one that keeps or shrinks it goes ahead, over or not.
            let most = self.blobs_most();
            let used = named_bytes(&tx)?;
            if used > most && used > used_before {
                let used = let_go_expired(&tx, &kept.id, used, most, self.clock.now())?;
                if used > most {
                    // Dropped, not committed: nothing let go, nothing kept.
                    return Err(PutError::Full { used, most });
                }
            }
        }
        tx.commit()?;
        Ok((kept, ended))
    }

    /// Keeps an approval ask the gate raised. `card`: the card there is
    /// already that it asked about; none for one still to be made, whose
    /// `content` is told instead ([`Approval::content`]).
    #[allow(clippy::too_many_arguments)]
    pub fn record_approval(&self, ask: &AskId, thread: &ThreadId, terms: &str, asked: &AskedTerms, card: Option<&CardId>, content: Option<&str>, now: Millis) -> Result<(), String> {
        let asked = serde_json::to_string(asked).map_err(|err| err.to_string())?;
        self.conn()
            .execute(
                "INSERT OR IGNORE INTO card_approval (ask, thread, terms_sha256, used_by, created_at, asked, card, content) VALUES (?1, ?2, ?3, NULL, ?4, ?5, ?6, ?7)",
                params![ask.as_str(), thread.as_str(), terms, now, asked, card.map(CardId::as_str), content],
            )
            .map(|_| ())
            .map_err(sql)
    }

    /// The card an approval is about: the one it was spent on, which it may
    /// have made, else the one there was already that it asked about.
    pub fn asks_about(&self, ask: &AskId) -> Result<Option<CardId>, String> {
        let card: Option<Option<String>> = self.conn().query_row("SELECT COALESCE(used_by, card) FROM card_approval WHERE ask = ?1", [ask.as_str()], |row| row.get(0)).optional().map_err(sql)?;
        Ok(card.flatten().and_then(|card| CardId::parse(&card).ok()))
    }

    /// Every approval whose answer may still take a card's link down: one
    /// not spent that asked about a card there is already, and one spent on
    /// a card whose link is out. Whether the link of a card whose row is
    /// damaged is out is not known: one spent on it is left out, and listed
    /// again once the row is mended; one not spent is listed all the same,
    /// and an answer that takes the link down waits for that
    /// ([`Store::get_sure`]).
    pub fn asked_about_cards(&self) -> Result<Vec<AskId>, String> {
        let conn = self.conn();
        let mut stmt = conn
            .prepare(
                "SELECT a.ask FROM card_approval a LEFT JOIN card c ON c.id = a.used_by
                 WHERE (a.used_by IS NULL AND a.card IS NOT NULL)
                    OR CASE WHEN json_valid(c.body) THEN json_extract(c.body, '$.visibility') = 'public_link' AND json_extract(c.body, '$.revoked_at') IS NULL ELSE 0 END
                 ORDER BY a.created_at, a.ask",
            )
            .map_err(sql)?;
        let asks = stmt.query_map([], |row| row.get::<_, String>(0)).map_err(sql)?.collect::<Result<Vec<_>, _>>().map_err(sql)?;
        Ok(asks.iter().filter_map(|ask| AskId::parse(ask).ok()).collect())
    }

    /// Spends an approval on `card`, which stays as it is.
    pub fn spend_approval(&self, ask: &AskId, card: &CardId) -> Result<(), String> {
        self.conn().execute(&format!("{SPEND} ask = ?2"), params![card.as_str(), ask.as_str()]).map(|_| ()).map_err(sql)
    }

    /// Spends an approval on the card it asked about as its ask is over: it
    /// opened nothing. One spent already, or about no card yet, stays as it
    /// is.
    pub fn retire_approval(&self, ask: &AskId) -> Result<(), String> {
        self.conn()
            .execute("UPDATE card_approval SET used_by = card, retired = '1', password_hash = NULL, password_command = NULL WHERE ask = ?1 AND used_by IS NULL AND card IS NOT NULL", [ask.as_str()])
            .map(|_| ())
            .map_err(sql)
    }

    /// Keeps that the member kept `card`, not public now, in Pill at `at`,
    /// by what he said on `ask`. That one is spent, with every approval about
    /// the card asked by then; one asked since still waits for him. Answers
    /// those it spent, and who asked each.
    pub fn say_kept(&self, card: &CardId, at: Millis, ask: &AskId) -> Result<Vec<(AskId, ThreadId)>, String> {
        let mut conn = self.conn();
        let tx = writing(&mut conn).map_err(sql)?;
        let ended = approvals_about(&tx, "card = ?1 AND used_by IS NULL AND (created_at <= ?2 OR ask = ?3)", params![card.as_str(), at, ask.as_str()]).map_err(sql)?;
        say(&tx, card, KEPT, at).map_err(sql)?;
        for (one, _) in &ended {
            tx.execute(&format!("{SPEND} ask = ?2"), params![card.as_str(), one.as_str()]).map_err(sql)?;
        }
        tx.commit().map_err(sql)?;
        Ok(ended)
    }

    /// Whether the member kept `card` in Pill, and it was not public since.
    pub fn kept_in(&self, card: &CardId) -> Result<bool, String> {
        self.conn().query_row("SELECT EXISTS (SELECT 1 FROM card_word WHERE card = ?1 AND word = ?2)", params![card.as_str(), KEPT], |row| row.get(0)).map_err(sql)
    }

    /// Whether the member put `card`'s link out after `at`: in the app, or
    /// by a yes he gave after it.
    pub fn shared_since(&self, card: &CardId, at: Millis) -> Result<bool, String> {
        self.said_since(card, SHARED, at)
    }

    /// Whether the member kept `card` in Pill after `at`, and it was not
    /// public since.
    pub fn kept_since(&self, card: &CardId, at: Millis) -> Result<bool, String> {
        self.said_since(card, KEPT, at)
    }

    fn said_since(&self, card: &CardId, word: &str, at: Millis) -> Result<bool, String> {
        self.conn().query_row("SELECT EXISTS (SELECT 1 FROM card_word WHERE card = ?1 AND word = ?2 AND at > ?3)", params![card.as_str(), word, at], |row| row.get(0)).map_err(sql)
    }

    /// The approvals about `card` that are spent, and who asked each.
    pub fn spent_about(&self, card: &CardId) -> Result<Vec<(AskId, ThreadId)>, String> {
        approvals_about(&self.conn(), "card = ?1 AND used_by = ?1", [card.as_str()]).map_err(sql)
    }

    /// The approvals about `card` not spent yet, and who asked each.
    pub fn unspent_about(&self, card: &CardId) -> Result<Vec<(AskId, ThreadId)>, String> {
        approvals_about(&self.conn(), "card = ?1 AND used_by IS NULL", [card.as_str()]).map_err(sql)
    }

    /// Those of [`Store::unspent_about`] asked by `at`.
    pub fn unspent_by(&self, card: &CardId, at: Millis) -> Result<Vec<(AskId, ThreadId)>, String> {
        approvals_about(&self.conn(), "card = ?1 AND used_by IS NULL AND created_at <= ?2", params![card.as_str(), at]).map_err(sql)
    }

    /// Keeps the password the member sets with an approval, in place of any
    /// before it. False when the ask is not one the gate raised, or was
    /// spent already.
    pub fn set_approval_password(&self, ask: &AskId, password: &ApprovedPassword) -> Result<bool, String> {
        self.conn()
            .execute("UPDATE card_approval SET password_hash = ?1, password_command = ?2 WHERE ask = ?3 AND used_by IS NULL", params![password.hash, password.command, ask.as_str()])
            .map(|n| n == 1)
            .map_err(sql)
    }

    /// Lets go of the password kept for `command`, and of no other's.
    pub fn drop_approval_password(&self, ask: &AskId, command: &str) -> Result<(), String> {
        self.conn().execute("UPDATE card_approval SET password_hash = NULL, password_command = NULL WHERE ask = ?1 AND password_command = ?2", params![ask.as_str(), command]).map(|_| ()).map_err(sql)
    }

    /// Forgets an approval not spent: it opens nothing any more.
    pub fn void_approval(&self, ask: &AskId) -> Result<(), String> {
        self.conn().execute("DELETE FROM card_approval WHERE ask = ?1 AND used_by IS NULL", [ask.as_str()]).map(|_| ()).map_err(sql)
    }

    const APPROVAL: &'static str = "SELECT ask, thread, terms_sha256, used_by, created_at, password_hash, password_command, asked, retired, opened_at, content FROM card_approval";

    fn approvals_where(&self, cond: &str, params: impl rusqlite::Params) -> Result<Vec<Approval>, String> {
        type Raw = (String, String, String, Option<String>, i64, Option<String>, Option<String>, Option<String>, Option<String>, Option<i64>, Option<String>);
        let conn = self.conn();
        let mut found = conn.prepare(&format!("{} WHERE {cond}", Self::APPROVAL)).map_err(sql)?;
        let raw: Vec<Raw> = found
            .query_map(params, |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?, row.get(6)?, row.get(7)?, row.get(8)?, row.get(9)?, row.get(10)?)))
            .map_err(sql)?
            .collect::<Result<_, _>>()
            .map_err(sql)?;
        let read = |(ask, thread, terms, used_by, created_at, hash, command, asked, retired, opened_at, content): Raw| {
            Some(Approval {
                ask: AskId::parse(&ask).ok()?,
                thread: ThreadId::parse(&thread).ok()?,
                terms,
                used_by: used_by.and_then(|c| CardId::parse(&c).ok()),
                retired: retired.is_some(),
                opened_at,
                created_at,
                // One with no command matches no answer: never dropped.
                password: hash.map(|hash| ApprovedPassword { hash, command: command.unwrap_or_default() }),
                asked: asked.and_then(|a| serde_json::from_str(&a).ok()),
                content,
            })
        };
        Ok(raw.into_iter().filter_map(read).collect())
    }

    /// An approval ask the gate raised, by its id.
    pub fn approval(&self, ask: &AskId) -> Result<Option<Approval>, String> {
        Ok(self.approvals_where("ask = ?1", [ask.as_str()])?.pop())
    }

    /// A thread's approvals for these terms, not spent, that hold a password
    /// of the member's, newest first.
    pub fn guarded_approvals(&self, thread: &ThreadId, terms: &str) -> Result<Vec<Approval>, String> {
        self.approvals_where("thread = ?1 AND terms_sha256 = ?2 AND used_by IS NULL AND password_hash IS NOT NULL ORDER BY created_at DESC, ask DESC", [thread.as_str(), terms])
    }

    /// A thread's approvals for these terms, not spent, that hold no
    /// password, oldest first.
    pub fn bare_approvals(&self, thread: &ThreadId, terms: &str) -> Result<Vec<Waiting>, String> {
        self.waiting_where("SELECT ask, content FROM card_approval WHERE thread = ?1 AND terms_sha256 = ?2 AND used_by IS NULL AND password_hash IS NULL ORDER BY created_at, ask", [thread.as_str(), terms])
    }

    /// A thread's other approvals for these terms than `but`, not spent,
    /// with a password on them or not, oldest first.
    pub fn others_waiting(&self, thread: &ThreadId, terms: &str, but: &AskId) -> Result<Vec<Waiting>, String> {
        self.waiting_where("SELECT ask, content FROM card_approval WHERE thread = ?1 AND terms_sha256 = ?2 AND used_by IS NULL AND ask <> ?3 ORDER BY created_at, ask", params![thread.as_str(), terms, but.as_str()])
    }

    /// Keeps that the *Always* an approval was answered with was carried
    /// out: `given`, the answer's place in the record's history. None: it
    /// was not, after all.
    pub fn mark_always(&self, ask: &AskId, given: Option<u64>) -> Result<(), String> {
        self.conn().execute("UPDATE card_approval SET always_given = ?1 WHERE ask = ?2", params![given.map(|seq| seq as i64), ask.as_str()]).map(|_| ()).map_err(sql)
    }

    /// The approvals spent on the cards of `project` (none: of no project)
    /// whose *Always* was carried out, each with the answer that said it
    /// ([`Store::mark_always`]): any may be why the scope's blanket approval
    /// is on, while that is its answer still.
    pub fn always_in(&self, project: Option<&ProjectId>) -> Result<Vec<(AskId, u64)>, String> {
        let conn = self.conn();
        let mut found = conn.prepare("SELECT a.ask, a.always_given FROM card_approval a JOIN card c ON c.id = a.used_by WHERE c.project IS ?1 AND a.always_given IS NOT NULL ORDER BY a.created_at, a.ask").map_err(sql)?;
        let asks = found.query_map(params![project.map(ProjectId::as_str)], |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))).map_err(sql)?.collect::<Result<Vec<_>, _>>().map_err(sql)?;
        Ok(asks.iter().filter_map(|(ask, given)| Some((AskId::parse(ask).ok()?, u64::try_from(*given).ok()?))).collect())
    }

    fn waiting_where(&self, query: &str, params: impl rusqlite::Params) -> Result<Vec<Waiting>, String> {
        let conn = self.conn();
        let mut found = conn.prepare(query).map_err(sql)?;
        let asks = found.query_map(params, |row| Ok((row.get::<_, String>(0)?, row.get(1)?))).map_err(sql)?.collect::<Result<Vec<_>, _>>().map_err(sql)?;
        Ok(asks.into_iter().filter_map(|(ask, content)| Some(Waiting { ask: AskId::parse(&ask).ok()?, content })).collect())
    }

    fn card_of(body: String) -> Option<Card> {
        serde_json::from_str(&body).ok()
    }

    pub fn get(&self, id: &CardId) -> Result<Option<Card>, String> {
        let body: Option<String> = self.conn().query_row("SELECT body FROM card WHERE id = ?1", [id.as_str()], |row| row.get(0)).optional().map_err(sql)?;
        Ok(body.and_then(Self::card_of))
    }

    /// The project of a card there is (none: of no project), as its row says
    /// beside its body: told of one whose body is damaged too.
    pub fn project_of(&self, id: &CardId) -> Result<Option<Option<ProjectId>>, String> {
        let project: Option<Option<String>> = self.conn().query_row("SELECT project FROM card WHERE id = ?1", [id.as_str()], |row| row.get(0)).optional().map_err(sql)?;
        project.map(|project| project.map(|project| ProjectId::parse(&project).map_err(|why| format!("{id}'s project is not read: {why}"))).transpose()).transpose()
    }

    /// [`Store::get`], where a card not found must be told from one whose row
    /// is there but damaged: an error, so what is to be done on it is tried
    /// again, never taken as done.
    pub fn get_sure(&self, id: &CardId) -> Result<Option<Card>, String> {
        let body: Option<String> = self.conn().query_row("SELECT body FROM card WHERE id = ?1", [id.as_str()], |row| row.get(0)).optional().map_err(sql)?;
        body.map(|body| serde_json::from_str(&body).map_err(|why| format!("{id}'s row is damaged: {why}"))).transpose()
    }

    /// The card a link's token names.
    pub fn by_token(&self, token: &str) -> Result<Option<Card>, String> {
        let body: Option<String> = self.conn().query_row("SELECT body FROM card WHERE token = ?1", [token], |row| row.get(0)).optional().map_err(sql)?;
        Ok(body.and_then(Self::card_of))
    }

    /// A scope's cards, newest change first: one project's, or with none
    /// every card. Held to `status` at `now` when given, `limit` at most.
    pub fn list(&self, project: Option<&ProjectId>, status: Option<CardStatus>, now: Millis, limit: usize) -> Result<Vec<Card>, String> {
        let conn = self.conn();
        let mut out = Vec::new();
        let mut push = |body: String| {
            if let Some(card) = Self::card_of(body) {
                if status.is_none_or(|s| card.status(now) == s) && out.len() < limit {
                    out.push(card);
                }
            }
        };
        match project {
            Some(project) => {
                let mut stmt = conn.prepare("SELECT body FROM card WHERE project = ?1 ORDER BY updated_at DESC, id DESC").map_err(sql)?;
                for body in stmt.query_map([project.as_str()], |row| row.get::<_, String>(0)).map_err(sql)? {
                    push(body.map_err(sql)?);
                }
            }
            None => {
                let mut stmt = conn.prepare("SELECT body FROM card ORDER BY updated_at DESC, id DESC").map_err(sql)?;
                for body in stmt.query_map([], |row| row.get::<_, String>(0)).map_err(sql)? {
                    push(body.map_err(sql)?);
                }
            }
        }
        Ok(out)
    }

    /// One thread's own cards, newest change first, at most `limit`: what
    /// a contact's conversation lists, read by its thread in SQL alone.
    pub fn list_by_thread(&self, thread: &ThreadId, project: Option<&ProjectId>, status: Option<CardStatus>, now: Millis, limit: usize) -> Result<Vec<Card>, String> {
        let conn = self.conn();
        let mut stmt = conn
            .prepare("SELECT body FROM card WHERE thread = ?1 AND project IS ?2 ORDER BY updated_at DESC, id DESC")
            .map_err(sql)?;
        let mut out = Vec::new();
        for body in stmt.query_map(params![thread.as_str(), project.map(|p| p.as_str().to_owned())], |row| row.get::<_, String>(0)).map_err(sql)? {
            if let Some(card) = Self::card_of(body.map_err(sql)?) {
                if status.is_none_or(|s| card.status(now) == s) {
                    out.push(card);
                    if out.len() >= limit {
                        break;
                    }
                }
            }
        }
        Ok(out)
    }

    /// A card's files.
    pub fn files(&self, id: &CardId) -> Result<Vec<CardFile>, String> {
        let conn = self.conn();
        let mut stmt = conn.prepare("SELECT name, sha256, mime, size FROM card_file WHERE card = ?1 ORDER BY name").map_err(sql)?;
        let rows = stmt
            .query_map([id.as_str()], |row| Ok(CardFile { name: row.get(0)?, sha256: row.get(1)?, mime: row.get(2)?, size: row.get::<_, i64>(3)? as u64 }))
            .map_err(sql)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(sql)
    }

    /// One of a card's files, by its name.
    pub fn file(&self, id: &CardId, name: &str) -> Result<Option<CardFile>, String> {
        self.conn()
            .query_row("SELECT name, sha256, mime, size FROM card_file WHERE card = ?1 AND name = ?2", params![id.as_str(), name], |row| {
                Ok(CardFile { name: row.get(0)?, sha256: row.get(1)?, mime: row.get(2)?, size: row.get::<_, i64>(3)? as u64 })
            })
            .optional()
            .map_err(sql)
    }

    /// Keeps bytes as a blob for `card`, one of the files a write keeps
    /// for it (`pending`, shared across them): refused before a byte is
    /// written where the cards that stay (every other one not expired)
    /// leave no room for it with the files kept for it already, as no
    /// letting go could make any. The write that names them is held to the
    /// room exactly ([`Store::put_checked`]).
    pub fn keep_for(&self, card: &CardId, name: &str, bytes: &[u8], mime: &str, pending: &mut Pending) -> Result<CardFile, String> {
        let sha = hex(&Sha256::digest(bytes));
        let most = self.blobs_most();
        let size = bytes.len() as u64;
        if size > 0 && !pending.shas.contains(&sha) {
            let now = self.clock.now();
            let conn = self.conn();
            let stays = format!("f.card <> ?1 AND NOT IFNULL({EXPIRED}, 0)");
            let staying: i64 = conn
                .query_row(
                    &format!("SELECT COALESCE(SUM(size), 0) FROM (SELECT MAX(f.size) AS size FROM card_file f JOIN card c ON c.id = f.card WHERE {stays} GROUP BY f.sha256)"),
                    params![card.as_str(), now],
                    |row| row.get(0),
                )
                .map_err(sql)?;
            let named: bool = conn
                .query_row(&format!("SELECT EXISTS (SELECT 1 FROM card_file f JOIN card c ON c.id = f.card WHERE {stays} AND f.sha256 = ?3)"), params![card.as_str(), now, sha], |row| row.get(0))
                .map_err(sql)?;
            let adds = if named { 0 } else { size };
            let used = (staying.max(0) as u64).saturating_add(pending.bytes).saturating_add(adds);
            if used > most {
                return Err(full_words(used, most));
            }
            pending.shas.insert(sha.clone());
            pending.bytes = pending.bytes.saturating_add(adds);
        }
        self.keep_hashed(sha, name, bytes, mime)
    }

    /// Keeps bytes as a blob, unchecked against the room; answers the file
    /// a card names them by.
    pub fn keep(&self, name: &str, bytes: &[u8], mime: &str) -> Result<CardFile, String> {
        self.keep_hashed(hex(&Sha256::digest(bytes)), name, bytes, mime)
    }

    fn keep_hashed(&self, sha: String, name: &str, bytes: &[u8], mime: &str) -> Result<CardFile, String> {
        let path = self.blobs.join(&sha);
        // Named again: young again, so no sweep takes it before the card
        // that names it is written. Where that cannot be said (a sweep
        // took it meanwhile), it is written afresh.
        let touched = path.is_file() && std::fs::File::options().write(true).open(&path).and_then(|kept| kept.set_modified(std::time::SystemTime::now())).is_ok();
        if !touched || !path.is_file() {
            let mut nonce = [0u8; 8];
            getrandom::fill(&mut nonce).map_err(|err| format!("no randomness for a staging name: {err}"))?;
            let staged = self.blobs.join(format!(".{sha}.{}.{}", std::process::id(), hex(&nonce)));
            std::fs::write(&staged, bytes).map_err(|err| format!("a card's file could not be kept: {err}"))?;
            std::fs::rename(&staged, &path).map_err(|err| {
                let _ = std::fs::remove_file(&staged);
                format!("a card's file could not be kept: {err}")
            })?;
        }
        Ok(CardFile { name: name.to_owned(), sha256: sha, mime: mime.to_owned(), size: bytes.len() as u64 })
    }

    /// Where a kept blob is on disk.
    pub fn blob_path(&self, file: &CardFile) -> Result<PathBuf, String> {
        if file.sha256.len() != 64 || !file.sha256.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("a card's file is not one the hub kept".into());
        }
        Ok(self.blobs.join(&file.sha256))
    }

    /// A kept blob's bytes.
    pub fn read(&self, file: &CardFile) -> Result<Vec<u8>, String> {
        std::fs::read(self.blob_path(file)?).map_err(|err| format!("a card's file could not be read: {err}"))
    }

    /// Removes every blob no card names that is at least `older` old.
    /// Blocking: run it off the runtime ([`super::Cards::maybe_sweep`]).
    pub fn sweep(&self, older: std::time::Duration) {
        let named: std::collections::HashSet<String> = {
            let conn = self.conn();
            let Ok(mut stmt) = conn.prepare("SELECT DISTINCT sha256 FROM card_file") else { return };
            let Ok(rows) = stmt.query_map([], |row| row.get::<_, String>(0)) else { return };
            rows.filter_map(Result::ok).collect()
        };
        let Ok(entries) = std::fs::read_dir(&self.blobs) else { return };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            let age = entry.metadata().and_then(|m| m.modified()).ok().and_then(|at| at.elapsed().ok());
            let old = age.is_none_or(|age| age >= older);
            let stale_staging = name.starts_with('.') && age.is_some_and(|age| age >= SWEEP_AFTER);
            if (name.len() == 64 && !named.contains(&name) && old) || stale_staging {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use pill_proto::cards::{CardPayload, CardTemplate};
    use pill_proto::Actor;

    fn dir(name: &str) -> PathBuf {
        let mut nonce = [0u8; 8];
        getrandom::fill(&mut nonce).unwrap();
        std::env::temp_dir().join(format!("pill-cards-{name}-{}-{}", std::process::id(), hex(&nonce)))
    }

    fn card(n: u8, project: Option<&str>, at: Millis) -> Card {
        Card {
            id: CardId::parse(&format!("crd_01JD00000000000000000000{n:02}")).unwrap(),
            token: format!("token-of-card-number-{n:02}"),
            version: 1,
            project: project.map(|p| ProjectId::parse(p).unwrap()),
            thread: None,
            created_by: Actor::Hub,
            created_at: at,
            updated_at: at,
            payload: CardPayload::Structured { template: CardTemplate::List, title: format!("Card {n}"), subtitle: None, summary: None, data: serde_json::json!({ "items": ["a"] }), accent: None, action_schema: None, actions: Vec::new() },
            visibility: CardVisibility::PublicLink,
            og_mode: CardOgMode::Rich,
            password_hash: None,
            password_by_member: false,
            password_epoch: 0,
            expires_at: Some(at + 100),
            revoked_at: None,
        }
    }

    #[test]
    fn cards_are_found_by_id_and_token_and_listed_newest_first() {
        let dir = dir("store");
        let store = Store::open(&dir).unwrap();
        let project = "prj_01JD0000000000000000000001";
        store.put(&card(1, Some(project), 10), Some(&[])).unwrap();
        store.put(&card(2, Some(project), 20), Some(&[])).unwrap();
        store.put(&card(3, None, 30), Some(&[])).unwrap();
        assert_eq!(store.by_token("token-of-card-number-02").unwrap().unwrap().payload.title(), "Card 2");
        let listed = store.list(Some(&ProjectId::parse(project).unwrap()), None, 0, 10).unwrap();
        assert_eq!(listed.iter().map(|c| c.payload.title().to_owned()).collect::<Vec<_>>(), ["Card 2", "Card 1"]);
        assert_eq!(store.list(None, Some(CardStatus::Expired), 125, 10).unwrap().len(), 2, "cards 1 and 2 expired at 110 and 120, card 3 not till 130");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_blob_lives_while_a_card_names_it() {
        let dir = dir("blob");
        let store = Store::open(&dir).unwrap();
        let c = card(1, None, 10);
        let file = store.keep("og", b"png bytes", "image/png").unwrap();
        store.put(&c, Some(std::slice::from_ref(&file))).unwrap();
        assert_eq!(store.read(&store.file(&c.id, "og").unwrap().unwrap()).unwrap(), b"png bytes");
        store.put(&c, Some(&[])).unwrap();
        assert!(store.read(&file).is_ok(), "young: kept a while");
        store.sweep(std::time::Duration::ZERO);
        assert!(store.read(&file).is_err(), "swept once no card names it");
        // Kept again after a sweep: written afresh.
        let again = store.keep("og", b"png bytes", "image/png").unwrap();
        assert_eq!(store.read(&again).unwrap(), b"png bytes");
        let _ = std::fs::remove_dir_all(dir);
    }

    /// A change made from an old version is refused; a revoke and a
    /// password epoch outlive any later write.
    #[test]
    fn writes_are_checked_and_revoke_and_epoch_only_go_one_way() {
        let dir = dir("cas");
        let store = Store::open(&dir).unwrap();
        let mut c = card(1, None, 10);
        store.put(&c, Some(&[])).unwrap();
        let mut a = c.clone();
        a.version = 2;
        a.payload = CardPayload::Structured { template: CardTemplate::List, title: "A".into(), subtitle: None, summary: None, data: serde_json::json!({ "items": ["a"] }), accent: None, action_schema: None, actions: Vec::new() };
        assert_eq!(store.put_checked(&a, Some(1), None, None).unwrap().version, 2);
        let mut b = c.clone();
        b.version = 2;
        assert_eq!(store.put_checked(&b, Some(1), None, None), Err(PutError::Conflict), "made from version 1, which is gone");
        // Revoked, then an older view written without a check: still revoked.
        let mut revoked = store.get(&c.id).unwrap().unwrap();
        revoked.revoked_at = Some(50);
        revoked.password_epoch = 3;
        revoked.version = 3;
        store.put_checked(&revoked, Some(2), None, None).unwrap();
        c.version = 9;
        let kept = store.put_checked(&c, None, None, None).unwrap();
        assert_eq!((kept.revoked_at, kept.password_epoch), (Some(50), 3));
        assert!(store.files(&c.id).unwrap().is_empty());
        let _ = std::fs::remove_dir_all(dir);
    }

    fn bytes(of: u8, n: usize) -> Vec<u8> {
        vec![of; n]
    }

    fn with_files(store: &Store, mut c: Card, files: &[(&str, Vec<u8>)]) -> Result<Card, PutError> {
        let kept: Vec<CardFile> = files.iter().map(|(name, b)| store.keep(name, b, "application/octet-stream").unwrap()).collect();
        c.version = store.get(&c.id).unwrap().map_or(1, |was| was.version);
        store.put_checked(&c, None, Some(&kept), None)
    }

    /// The room is hub-wide and counts each blob once, however many cards
    /// name it; a write past it is refused and keeps nothing.
    #[test]
    fn the_room_counts_each_blob_once_and_a_write_past_it_keeps_nothing() {
        let dir = dir("room");
        let clock = Arc::new(crate::clock::ManualClock::at(0));
        let store = Store::open_with(&dir, clock).unwrap();
        assert_eq!(store.blobs_most(), BLOBS_MOST_DEFAULT);
        store.set_blobs_most(100);
        let mut one = card(1, None, 10);
        one.expires_at = None;
        with_files(&store, one.clone(), &[("index", bytes(b'a', 60))]).unwrap();
        let mut two = card(2, None, 10);
        two.expires_at = None;
        with_files(&store, two.clone(), &[("index", bytes(b'a', 60)), ("og", bytes(b'a', 60))]).unwrap();
        assert_eq!(store.blobs_used().unwrap(), 60, "one blob, named three times");
        let three = card(3, None, 10);
        let refused = with_files(&store, three.clone(), &[("index", bytes(b'b', 50))]).unwrap_err();
        assert_eq!(refused, PutError::Full { used: 110, most: 100 });
        assert!(refused.to_string().contains("room for cards' files is full"), "{refused}");
        assert!(store.get(&three.id).unwrap().is_none() && store.files(&three.id).unwrap().is_empty(), "nothing kept");
        assert_eq!(store.blobs_used().unwrap(), 60);
        // Kept for a card: refused before a byte is written.
        let b = bytes(b'f', 50);
        assert!(store.keep_for(&three.id, "index", &b, "text/html", &mut Pending::default()).unwrap_err().contains("room for cards' files is full"));
        let unwritten = CardFile { name: "index".into(), sha256: hex(&Sha256::digest(&b)), mime: "text/html".into(), size: 50 };
        assert!(store.read(&unwritten).is_err(), "never written");
        // A blob another card names already takes no more room.
        assert_eq!(store.keep_for(&three.id, "index", &bytes(b'a', 60), "text/html", &mut Pending::default()).unwrap().size, 60);
        // A card's own files are its to replace: counted without them.
        assert!(store.keep_for(&one.id, "index", &bytes(b'c', 40), "text/html", &mut Pending::default()).is_ok());
        // A write that does not grow what is kept goes ahead over the room.
        store.set_blobs_most(10);
        let mut renamed = store.get(&one.id).unwrap().unwrap();
        renamed.payload = CardPayload::Structured { template: CardTemplate::List, title: "Renamed".into(), subtitle: None, summary: None, data: serde_json::json!({ "items": ["a"] }), accent: None, action_schema: None, actions: Vec::new() };
        store.put_checked(&renamed, Some(1), None, None).unwrap();
        with_files(&store, renamed, &[("index", bytes(b'a', 60))]).unwrap();
        let _ = std::fs::remove_dir_all(dir);
    }

    /// A card's files are held to the room together: the one that would
    /// take it past is refused before it is written, a blob kept twice
    /// for the card counted once.
    #[test]
    fn a_cards_files_are_held_to_the_room_together_before_any_is_written() {
        let dir = dir("together");
        let store = Store::open_with(&dir, Arc::new(crate::clock::ManualClock::at(0))).unwrap();
        store.set_blobs_most(100);
        let mut live = card(1, None, 10);
        live.expires_at = None;
        with_files(&store, live, &[("index", bytes(b'a', 40))]).unwrap();
        let new = card(2, None, 10);
        let mut pending = Pending::default();
        store.keep_for(&new.id, "index", &bytes(b'b', 40), "text/html", &mut pending).unwrap();
        store.keep_for(&new.id, "asset:again", &bytes(b'b', 40), "text/html", &mut pending).unwrap();
        // One the live card names takes no more room.
        store.keep_for(&new.id, "asset:shared", &bytes(b'a', 40), "text/html", &mut pending).unwrap();
        let third = bytes(b'c', 40);
        let refused = store.keep_for(&new.id, "og", &third, "image/png", &mut pending).unwrap_err();
        assert!(refused.contains("120 bytes of 100 bytes"), "{refused}");
        let unwritten = CardFile { name: "og".into(), sha256: hex(&Sha256::digest(&third)), mime: String::new(), size: 40 };
        assert!(store.read(&unwritten).is_err(), "never written");
        // Each alone would have fitted.
        assert!(store.keep_for(&new.id, "og", &third, "image/png", &mut Pending::default()).is_ok());
        let _ = std::fs::remove_dir_all(dir);
    }

    /// Past the room, expired cards' files are let go, the longest
    /// unchanged first and only as many as it takes; a live card's never.
    /// One let go is never written again but to revoke it.
    #[test]
    fn expired_cards_files_are_let_go_oldest_first_and_live_ones_never() {
        let dir = dir("let-go");
        let clock = Arc::new(crate::clock::ManualClock::at(0));
        let store = Store::open_with(&dir, clock.clone()).unwrap();
        store.set_blobs_most(100);
        // Expire at 110 and 120; the third lives till 1100.
        let (one, two, three) = (card(1, None, 10), card(2, None, 20), card(3, None, 1000));
        with_files(&store, one.clone(), &[("index", bytes(b'a', 40))]).unwrap();
        with_files(&store, two.clone(), &[("index", bytes(b'b', 40)), ("og", bytes(b'c', 20))]).unwrap();
        with_files(&store, three.clone(), &[("og", bytes(b'c', 20))]).unwrap();
        assert_eq!(store.blobs_used().unwrap(), 100);
        clock.set(500);
        // Room for 30 more: the first card's 40 let go, the second's kept.
        let four = card(4, None, 500);
        with_files(&store, four.clone(), &[("index", bytes(b'd', 30))]).unwrap();
        assert!(store.files(&one.id).unwrap().is_empty());
        assert_eq!(store.files(&two.id).unwrap().len(), 2);
        assert!(store.released(&one.id).unwrap() && !store.released(&two.id).unwrap());
        assert_eq!(store.blobs_used().unwrap(), 90);
        // Let go: never written again, but revoked.
        let mut again = store.get(&one.id).unwrap().unwrap();
        assert_eq!(store.put_checked(&again, None, Some(&[]), None), Err(PutError::Released));
        assert_eq!(store.put_checked(&again, None, None, None), Err(PutError::Released));
        again.revoked_at = Some(500);
        assert_eq!(store.put_checked(&again, None, Some(&[]), None).unwrap().revoked_at, Some(500));
        // 60 more: the second card's 40 let go would leave its picture,
        // which the live third card names, so 110: refused, and nothing
        // let go after all.
        let five = card(5, None, 500);
        assert_eq!(with_files(&store, five.clone(), &[("index", bytes(b'e', 60))]), Err(PutError::Full { used: 110, most: 100 }));
        assert_eq!(store.files(&two.id).unwrap().len(), 2, "kept: the refused write let nothing go");
        assert!(!store.released(&two.id).unwrap());
        assert_eq!(store.files(&three.id).unwrap().len(), 1);
        // Asked of `keep_for` first: the live cards (20 + 30) leave room
        // for 50, the expired second card's files aside.
        assert!(store.keep_for(&five.id, "index", &bytes(b'e', 60), "text/html", &mut Pending::default()).is_err());
        assert!(store.keep_for(&five.id, "index", &bytes(b'e', 50), "text/html", &mut Pending::default()).is_ok());
        // Unnamed now, the first card's blob is swept.
        store.sweep(std::time::Duration::ZERO);
        let gone = CardFile { name: "index".into(), sha256: hex(&Sha256::digest(bytes(b'a', 40))), mime: String::new(), size: 40 };
        assert!(store.read(&gone).is_err());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn an_approvals_password_is_kept_until_it_is_spent_and_an_older_table_takes_one() {
        let dir = dir("approval-password");
        // A store from before an approval could carry a password.
        std::fs::create_dir_all(&dir).unwrap();
        let old = Connection::open(dir.join("cards.db")).unwrap();
        old.execute_batch("CREATE TABLE card_approval (ask TEXT PRIMARY KEY, thread TEXT NOT NULL, terms_sha256 TEXT NOT NULL, used_by TEXT, created_at INTEGER NOT NULL)").unwrap();
        let (ask, thread) = (AskId::parse("ask_01JD0000000000000000000001").unwrap(), ThreadId::parse("thr_01JD0000000000000000000001").unwrap());
        old.execute("INSERT INTO card_approval VALUES (?1, ?2, 'digest', NULL, 5)", params![ask.as_str(), thread.as_str()]).unwrap();
        drop(old);
        let store = Store::open(&dir).unwrap();
        let before = store.approval(&ask).unwrap().unwrap();
        assert_eq!((before.password, before.asked), (None, None));
        let with = |hash: &str, command: &str| ApprovedPassword { hash: hash.into(), command: command.into() };
        assert!(store.set_approval_password(&ask, &with("$argon2id$one", "c1")).unwrap());
        store.drop_approval_password(&ask, "another").unwrap();
        assert_eq!(store.approval(&ask).unwrap().unwrap().password, Some(with("$argon2id$one", "c1")), "only its own is let go");
        store.drop_approval_password(&ask, "c1").unwrap();
        assert_eq!(store.approval(&ask).unwrap().unwrap().password, None);
        assert_eq!(store.guarded_approvals(&thread, "digest").unwrap(), [], "none holds a password");
        assert!(store.set_approval_password(&ask, &with("$argon2id$two", "c2")).unwrap());
        drop(store);
        // Opened again: kept, and the columns are not added twice.
        let store = Store::open(&dir).unwrap();
        assert_eq!(store.guarded_approvals(&thread, "digest").unwrap().into_iter().map(|a| a.password).collect::<Vec<_>>(), [Some(with("$argon2id$two", "c2"))]);
        assert_eq!(store.guarded_approvals(&thread, "other").unwrap(), [], "other terms");
        let c = card(1, None, 5);
        store.put_checked(&c, None, Some(&[]), Some(&ask)).unwrap();
        let spent = store.approval(&ask).unwrap().unwrap();
        assert_eq!((spent.used_by, spent.password), (Some(c.id.clone()), None), "spent: its hash is let go");
        assert!(!store.set_approval_password(&ask, &with("late", "c3")).unwrap(), "never on a spent one");
        store.void_approval(&ask).unwrap();
        assert_eq!(store.approval(&ask).unwrap().unwrap().used_by, Some(c.id), "a spent one is never forgotten");
        let unknown = AskId::parse("ask_01JD0000000000000000000009").unwrap();
        assert!(!store.set_approval_password(&unknown, &with("x", "c4")).unwrap(), "nor one the gate did not raise");
        let _ = std::fs::remove_dir_all(dir);
    }

    /// The store under `dir` opened by `many` at the same moment: each opens.
    fn open_at_once(dir: &Path, many: usize) {
        let start = Arc::new(std::sync::Barrier::new(many));
        let opening: Vec<_> = (0..many)
            .map(|_| {
                let (dir, start) = (dir.to_owned(), start.clone());
                std::thread::spawn(move || {
                    start.wait();
                    Store::open(&dir).map(|_| ())
                })
            })
            .collect();
        for one in opening {
            one.join().unwrap().unwrap();
        }
    }

    /// A store no one has opened yet, opened by several at once: each opens,
    /// though all but one find it being put in WAL mode, which SQLite does
    /// not wait for. Many rounds: one alone often passes by luck.
    #[test]
    fn a_new_store_opened_by_several_at_once_opens_for_each() {
        for _ in 0..20 {
            let dir = dir("new-at-once");
            open_at_once(&dir, 8);
            let store = Store::open(&dir).unwrap();
            assert_eq!(store.conn().query_row("PRAGMA journal_mode", [], |row| row.get::<_, String>(0)).unwrap(), "wal");
            assert!(approval_columns_missing(&store.conn()).unwrap().is_empty());
            drop(store);
            let _ = std::fs::remove_dir_all(dir);
        }
    }

    /// A store with nothing to make opens while another writes to it, and
    /// waits for writers as ever once open.
    #[test]
    fn an_up_to_date_store_opens_without_waiting_for_a_writer() {
        let dir = dir("fast-open");
        drop(Store::open(&dir).unwrap());
        let writer = Connection::open(dir.join("cards.db")).unwrap();
        writer.execute_batch("BEGIN IMMEDIATE").unwrap();
        // No wait at all: any lock it asked for would refuse it.
        let store = Store::open_within(&dir, Arc::new(SystemClock), Duration::ZERO).unwrap();
        assert_eq!(store.conn().query_row("PRAGMA busy_timeout", [], |row| row.get::<_, i64>(0)).unwrap(), OPEN_WAIT.as_millis() as i64);
        writer.execute_batch("ROLLBACK").unwrap();
        // One without an index, or a later column, is not up to date: it is
        // made, once the writer is done.
        for (gone, back) in [
            ("DROP INDEX card_send_channel", "SELECT COUNT(*) FROM sqlite_master WHERE name = 'card_send_channel'"),
            ("DROP TABLE card_word", "SELECT COUNT(*) FROM sqlite_master WHERE name = 'card_word'"),
            ("ALTER TABLE card_approval DROP COLUMN always_given", "SELECT COUNT(*) FROM pragma_table_info('card_approval') WHERE name = 'always_given'"),
        ] {
            writer.execute_batch(&format!("{gone}; BEGIN IMMEDIATE")).unwrap();
            assert!(!up_to_date(&writer).unwrap(), "{gone}");
            let refused = Store::open_within(&dir, Arc::new(SystemClock), Duration::ZERO).map(|_| ()).unwrap_err();
            assert!(refused.contains("locked"), "{gone}: {refused}");
            writer.execute_batch("ROLLBACK").unwrap();
            let made = Store::open(&dir).unwrap();
            assert_eq!(made.conn().query_row(back, [], |row| row.get::<_, i64>(0)).unwrap(), 1, "{gone}");
        }
        let _ = std::fs::remove_dir_all(dir);
    }

    /// Putting a store in WAL mode waits till it is told to and no later,
    /// whatever the connection waited for before.
    #[test]
    fn no_try_at_wal_mode_waits_past_the_time_given() {
        let dir = dir("wal-until");
        std::fs::create_dir_all(&dir).unwrap();
        let writer = Connection::open(dir.join("cards.db")).unwrap();
        writer.execute_batch("CREATE TABLE other (n INTEGER); BEGIN EXCLUSIVE").unwrap();
        let conn = Connection::open(dir.join("cards.db")).unwrap();
        conn.busy_timeout(Duration::from_secs(60)).unwrap();
        let began = Instant::now();
        let refused = write_ahead(&conn, began + Duration::from_millis(200)).unwrap_err();
        assert_eq!(refused.sqlite_error_code(), Some(ErrorCode::DatabaseBusy));
        let took = began.elapsed();
        assert!(took >= Duration::from_millis(150) && took < Duration::from_secs(30), "{took:?}");
        writer.execute_batch("ROLLBACK").unwrap();
        write_ahead(&conn, Instant::now() + OPEN_WAIT).unwrap();
        let _ = std::fs::remove_dir_all(dir);
    }

    /// A card read and then written while another connection writes waits
    /// for that write, never refused at once: a link taken back comes down.
    #[test]
    fn a_change_waits_for_another_connections_write() {
        let dir = dir("waits-its-turn");
        let store = Store::open(&dir).unwrap();
        let out = card(1, None, 5);
        store.put(&out, Some(&[])).unwrap();
        let other = Connection::open(dir.join("cards.db")).unwrap();
        other.execute_batch("BEGIN IMMEDIATE; INSERT INTO card_released (card, at) VALUES ('crd_other', 1);").unwrap();
        let done = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(300));
            other.execute_batch("COMMIT").unwrap();
        });
        let down = Card { visibility: CardVisibility::InAppOnly, version: 2, ..out.clone() };
        store.put_over(&down, Some(1), None, Word::default()).unwrap();
        done.join().unwrap();
        assert_eq!(store.get(&out.id).unwrap().unwrap().visibility, CardVisibility::InAppOnly);
        let _ = std::fs::remove_dir_all(dir);
    }

    /// A store from before an approval named its card, opened by several at
    /// once: each opens, the columns added once, its approvals as they were.
    #[test]
    fn an_older_store_opened_by_several_at_once_names_no_card_for_its_approvals() {
        let dir = dir("approval-card");
        std::fs::create_dir_all(&dir).unwrap();
        let old = Connection::open(dir.join("cards.db")).unwrap();
        old.execute_batch("PRAGMA journal_mode = WAL; CREATE TABLE card_approval (ask TEXT PRIMARY KEY, thread TEXT NOT NULL, terms_sha256 TEXT NOT NULL, used_by TEXT, created_at INTEGER NOT NULL, password_hash TEXT, password_command TEXT, asked TEXT)").unwrap();
        let ask = |n: u8| AskId::parse(&format!("ask_01JD00000000000000000000{n:02}")).unwrap();
        let thread = ThreadId::parse("thr_01JD0000000000000000000001").unwrap();
        old.execute("INSERT INTO card_approval VALUES (?1, ?2, 'digest', NULL, 5, 'h', 'c', NULL)", params![ask(1).as_str(), thread.as_str()]).unwrap();
        drop(old);
        open_at_once(&dir, 8);
        let store = Store::open(&dir).unwrap();
        assert!(approval_columns_missing(&store.conn()).unwrap().is_empty());
        assert_eq!(store.approval(&ask(1)).unwrap().unwrap().password, Some(ApprovedPassword { hash: "h".into(), command: "c".into() }));
        assert_eq!((store.asks_about(&ask(1)).unwrap(), store.asked_about_cards().unwrap()), (None, Vec::new()), "it names no card");
        // One kept since does, till it is spent.
        let asked = AskedTerms { title: "Weight".into(), kind: "stat".into(), expires_in_days: Some(7), password: None, replaces_yours: false, preview_hidden: false, already_public: false, keeps_expiry: false };
        let c = card(1, None, 5);
        store.record_approval(&ask(2), &thread, "digest", &asked, Some(&c.id), None, 6).unwrap();
        assert_eq!((store.asks_about(&ask(2)).unwrap(), store.asked_about_cards().unwrap()), (Some(c.id.clone()), vec![ask(2)]));
        store.spend_approval(&ask(2), &c.id).unwrap();
        assert_eq!((store.asks_about(&ask(2)).unwrap(), store.asked_about_cards().unwrap()), (Some(c.id.clone()), Vec::new()));
        // Over, not used: said so. One that names no card is left as it is.
        store.record_approval(&ask(3), &thread, "digest", &asked, Some(&c.id), None, 7).unwrap();
        for n in 1..=3 {
            store.retire_approval(&ask(n)).unwrap();
        }
        let stands = |n: u8| store.approval(&ask(n)).unwrap().map(|kept| (kept.used_by, kept.retired)).unwrap();
        assert_eq!([stands(1), stands(2), stands(3)], [(None, false), (Some(c.id.clone()), false), (Some(c.id.clone()), true)]);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_card_the_member_kept_is_kept_till_it_is_public_again() {
        let dir = dir("word");
        let store = Store::open(&dir).unwrap();
        let ask = |n: u8| AskId::parse(&format!("ask_01JD00000000000000000000{n:02}")).unwrap();
        let thread = ThreadId::parse("thr_01JD0000000000000000000001").unwrap();
        let asked = AskedTerms { title: "Weight".into(), kind: "stat".into(), expires_in_days: Some(7), password: None, replaces_yours: false, preview_hidden: false, already_public: false, keeps_expiry: false };
        let (out, other) = (card(1, None, 10), card(2, None, 10));
        for (n, about) in [(1, &out), (2, &out), (3, &other)] {
            store.put(about, Some(&[])).unwrap();
            store.record_approval(&ask(n), &thread, "digest", &asked, Some(&about.id), None, i64::from(n)).unwrap();
        }
        // Kept with one answer: the card's others are spent with it, no
        // other card's.
        let inside = Card { visibility: CardVisibility::InAppOnly, version: 2, updated_at: 20, ..out.clone() };
        store.put_checked(&inside, Some(1), None, Some(&ask(1))).unwrap();
        assert!(store.kept_in(&out.id).unwrap() && !store.kept_in(&other.id).unwrap());
        assert_eq!(store.spent_about(&out.id).unwrap(), [(ask(1), thread.clone()), (ask(2), thread.clone())]);
        assert_eq!(store.asked_about_cards().unwrap(), [ask(3)]);
        // Changed and still in Pill: kept. Public again: no more.
        store.put_checked(&Card { version: 3, ..inside.clone() }, Some(2), None, None).unwrap();
        assert!(store.kept_in(&out.id).unwrap());
        store.put_checked(&Card { visibility: CardVisibility::PublicLink, version: 4, ..inside.clone() }, Some(3), None, None).unwrap();
        assert!(!store.kept_in(&out.id).unwrap());
        // The member's own share, by when it was.
        store.put_over(&Card { visibility: CardVisibility::PublicLink, version: 5, ..inside }, Some(4), None, Word { yes_at: Some(30), ..Word::default() }).unwrap();
        assert!(store.shared_since(&out.id, 29).unwrap() && !store.shared_since(&out.id, 30).unwrap());
        // By an answer given at 40: what was asked by then ends with it, the
        // ask answered whenever it was made, and one asked since waits.
        for (n, at) in [(5, 40), (6, 41), (7, 42)] {
            store.record_approval(&ask(n), &thread, "digest", &asked, Some(&out.id), None, at).unwrap();
        }
        assert_eq!(store.say_kept(&out.id, 40, &ask(7)).unwrap(), [(ask(5), thread.clone()), (ask(7), thread.clone())]);
        assert_eq!(store.unspent_about(&out.id).unwrap(), [(ask(6), thread.clone())]);
        store.void_approval(&ask(6)).unwrap();
        assert!(store.kept_in(&out.id).unwrap() && !store.shared_since(&out.id, 0).unwrap(), "the last word alone");
        assert!(store.kept_since(&out.id, 39).unwrap() && !store.kept_since(&out.id, 40).unwrap());
        // A yes counts from when he gave it, not from when it was used, and
        // never before a later one.
        let yes = |version: u32, ask: &AskId, at: Millis| {
            let card = Card { version, updated_at: 90, ..other.clone() };
            store.put_over(&card, Some(version - 1), None, Word { approval: Some(ask), yes_at: Some(at), ..Word::default() }).unwrap();
        };
        yes(2, &ask(3), 50);
        assert!(store.shared_since(&other.id, 49).unwrap() && !store.shared_since(&other.id, 50).unwrap());
        store.record_approval(&ask(4), &thread, "digest", &asked, Some(&other.id), None, 4).unwrap();
        yes(3, &ask(4), 45);
        assert!(store.shared_since(&other.id, 49).unwrap());
        // What each let a link out on; one spent beside another, on none.
        let opened = |n: u8| store.approval(&ask(n)).unwrap().unwrap().opened_at;
        assert_eq!([opened(1), opened(2), opened(3), opened(4)], [None, None, Some(50), Some(45)]);
        // Spent, with its card's link out (`out`'s is too): read at a start
        // still, and it takes the card in though it is spent.
        assert_eq!(store.asked_about_cards().unwrap(), [ask(1), ask(2), ask(3), ask(4), ask(5), ask(7)]);
        let taken_in = Card { visibility: CardVisibility::InAppOnly, version: 4, ..other.clone() };
        assert_eq!(store.put_checked(&taken_in, Some(3), None, Some(&ask(3))), Err(PutError::ApprovalUsed));
        store.put_over(&taken_in, Some(3), None, Word { approval: Some(&ask(3)), again: true, ..Word::default() }).unwrap();
        assert!(store.kept_in(&other.id).unwrap());
        assert_eq!(store.asked_about_cards().unwrap(), [ask(1), ask(2), ask(5), ask(7)], "none of a card in Pill");
        let _ = std::fs::remove_dir_all(dir);
    }

    /// Taken in on what he said at 20: what was asked about the card by then
    /// is spent, what was asked since waits, and the word is dated then.
    #[test]
    fn a_link_taken_in_late_spends_only_what_was_asked_by_the_time_he_spoke() {
        let dir = dir("kept-at");
        let store = Store::open(&dir).unwrap();
        let ask = |n: u8| AskId::parse(&format!("ask_01JD00000000000000000000{n:02}")).unwrap();
        let thread = ThreadId::parse("thr_01JD0000000000000000000001").unwrap();
        let asked = AskedTerms { title: "Weight".into(), kind: "stat".into(), expires_in_days: Some(7), password: None, replaces_yours: false, preview_hidden: false, already_public: true, keeps_expiry: false };
        let out = card(1, None, 10);
        store.put(&out, Some(&[])).unwrap();
        for (n, at) in [(1, 11), (2, 20), (3, 21)] {
            store.record_approval(&ask(n), &thread, "digest", &asked, Some(&out.id), None, at).unwrap();
        }
        assert_eq!(store.unspent_by(&out.id, 20).unwrap(), [(ask(1), thread.clone()), (ask(2), thread.clone())]);
        let inside = Card { visibility: CardVisibility::InAppOnly, version: 2, updated_at: 90, ..out.clone() };
        store.put_over(&inside, Some(1), None, Word { approval: Some(&ask(1)), again: true, kept_at: Some(20), ..Word::default() }).unwrap();
        assert_eq!(store.spent_about(&out.id).unwrap(), [(ask(1), thread.clone()), (ask(2), thread.clone())]);
        assert_eq!(store.unspent_about(&out.id).unwrap(), [(ask(3), thread.clone())]);
        assert!(store.kept_since(&out.id, 19).unwrap() && !store.kept_since(&out.id, 20).unwrap());
        let _ = std::fs::remove_dir_all(dir);
    }

    /// What a write of a card ends of the approvals about it not used yet: all
    /// of them as its link goes out, ends later or gets a password of the
    /// member's, and as the member ends it sooner, or hides its preview, in
    /// the app; none as an agent does, nor where nothing of that changes.
    #[test]
    fn a_write_ends_older_approvals_by_what_it_changes_and_who_makes_it() {
        let dir = dir("ends");
        let store = Store::open(&dir).unwrap();
        let thread = ThreadId::parse("thr_01JD0000000000000000000001").unwrap();
        let asked = AskedTerms { title: "Weight".into(), kind: "stat".into(), expires_in_days: Some(7), password: None, replaces_yours: false, preview_hidden: false, already_public: true, keeps_expiry: false };
        let ends = |at: Option<Millis>| Card { expires_at: at, ..card(1, None, 10) };
        let guarded = |hash: &str, by_member: bool| Card { password_hash: Some(hash.into()), password_by_member: by_member, ..ends(Some(110)) };
        let inside = Card { visibility: CardVisibility::InAppOnly, ..ends(Some(50)) };
        let revoked = Card { revoked_at: Some(20), ..ends(Some(50)) };
        let shown = ends(Some(110));
        let hidden = Card { og_mode: CardOgMode::Minimal, ..ends(Some(110)) };
        let cases = [
            ("a sooner end", ends(Some(110)), ends(Some(50)), false, true),
            ("an end where it had none", ends(None), ends(Some(50)), false, true),
            ("the end it had", ends(Some(110)), ends(Some(110)), false, false),
            ("none, as it had", ends(None), ends(None), false, false),
            ("taken in, with a sooner end", ends(Some(110)), inside, false, false),
            ("turned off, with a sooner end", ends(Some(110)), revoked, false, false),
            ("a later end", ends(Some(50)), ends(Some(110)), true, true),
            ("no end any more", ends(Some(50)), ends(None), true, true),
            ("put out, to end sooner", Card { visibility: CardVisibility::InAppOnly, ..ends(Some(110)) }, ends(Some(50)), true, true),
            ("the member's first password", ends(Some(110)), guarded("a", true), true, true),
            ("another of the member's", guarded("a", true), guarded("b", true), true, true),
            ("the agent's, made the member's as it is", guarded("a", false), guarded("a", true), true, true),
            ("the member's, as it was", guarded("a", true), guarded("a", true), false, false),
            ("another of the agent's", guarded("a", false), guarded("b", false), false, false),
            ("its preview hidden", shown.clone(), hidden.clone(), false, true),
            ("its preview shown again", hidden.clone(), shown.clone(), false, false),
            ("its preview hidden, as it was", hidden.clone(), hidden.clone(), false, false),
            ("taken in, its preview hidden", shown.clone(), Card { visibility: CardVisibility::InAppOnly, ..hidden.clone() }, false, false),
            ("turned off, its preview hidden", shown, Card { revoked_at: Some(20), ..hidden }, false, false),
        ];
        let mut n = 0u8;
        for (what, before, after, by_agent, by_member) in cases {
            for (by_member, over) in [(false, by_agent), (true, by_member)] {
                n += 1;
                let id = CardId::parse(&format!("crd_01JD00000000000000000000{n:02}")).unwrap();
                let ask = AskId::parse(&format!("ask_01JD00000000000000000000{n:02}")).unwrap();
                let as_card = |card: &Card, version: u32| Card { id: id.clone(), token: format!("token-of-card-number-{n:02}"), version, ..card.clone() };
                store.put(&as_card(&before, 1), Some(&[])).unwrap();
                store.record_approval(&ask, &thread, "digest", &asked, Some(&id), None, 11).unwrap();
                let (_, ended) = store.put_ending(&as_card(&after, 2), Some(1), None, Word { by_member, ..Word::default() }).unwrap();
                let expected = if over { vec![(ask, thread.clone())] } else { Vec::new() };
                assert_eq!(ended, expected, "{what}, by the member: {by_member}");
                assert_eq!(store.spent_about(&id).unwrap(), expected, "{what}, by the member: {by_member}: spent, never forgotten");
                assert_eq!(store.unspent_about(&id).unwrap().is_empty(), over, "{what}, by the member: {by_member}");
            }
        }
        let _ = std::fs::remove_dir_all(dir);
    }

    /// One damaged card's row is passed over, and mended it is listed again.
    #[test]
    fn a_damaged_card_keeps_no_other_approval_from_being_listed() {
        let dir = dir("damaged");
        let store = Store::open(&dir).unwrap();
        let ask = |n: u8| AskId::parse(&format!("ask_01JD00000000000000000000{n:02}")).unwrap();
        let thread = ThreadId::parse("thr_01JD0000000000000000000001").unwrap();
        let asked = AskedTerms { title: "Weight".into(), kind: "stat".into(), expires_in_days: Some(7), password: None, replaces_yours: false, preview_hidden: false, already_public: false, keeps_expiry: false };
        for n in 1..=2 {
            store.record_approval(&ask(n), &thread, "digest", &asked, None, None, i64::from(n)).unwrap();
            store.put_checked(&card(n, None, 10), None, Some(&[]), Some(&ask(n))).unwrap();
        }
        // Not used yet: of a card there is, whatever its row says.
        store.record_approval(&ask(3), &thread, "digest", &asked, Some(&card(1, None, 10).id), None, 3).unwrap();
        assert_eq!(store.asked_about_cards().unwrap(), [ask(1), ask(2), ask(3)]);
        let whole = serde_json::to_string(&card(1, None, 10)).unwrap();
        for damaged in ["damaged", "", &whole[..whole.len() / 2]] {
            store.conn().execute("UPDATE card SET body = ?1 WHERE id = ?2", params![damaged, card(1, None, 10).id.as_str()]).unwrap();
            assert_eq!(store.asked_about_cards().unwrap(), [ask(2), ask(3)], "{damaged:?}");
        }
        store.conn().execute("UPDATE card SET body = ?1 WHERE id = ?2", params![whole, card(1, None, 10).id.as_str()]).unwrap();
        assert_eq!(store.asked_about_cards().unwrap(), [ask(1), ask(2), ask(3)]);
        let _ = std::fs::remove_dir_all(dir);
    }

    /// One damaged card's row keeps no other card's files from being kept,
    /// no expired one's from being let go, and no line from being told what
    /// it missed. Its own files stay: whether it expired is not known.
    #[test]
    fn a_damaged_card_holds_up_no_other_card() {
        let dir = dir("damaged-files");
        let clock = Arc::new(crate::clock::ManualClock::at(0));
        let store = Store::open_with(&dir, clock.clone()).unwrap();
        store.set_blobs_most(100);
        // Both expired by 500; the damaged one unchanged the longest.
        let (damaged, expired) = (card(1, None, 10), card(2, None, 20));
        for (c, of) in [(&damaged, b'a'), (&expired, b'b')] {
            with_files(&store, c.clone(), &[("index", bytes(of, 40))]).unwrap();
            store.record_send(&CardSend { card: c.id.clone(), channel: "iMessage".into(), kind: "phone".into(), address: "+15550001".into(), provider_id: format!("p-{of}"), version: 0, at: 20 }).unwrap();
        }
        assert_eq!(store.behind("iMessage").unwrap(), [damaged.id.clone(), expired.id.clone()]);
        clock.set(500);
        let whole = serde_json::to_string(&damaged).unwrap();
        let put = |body: &str| store.conn().execute("UPDATE card SET body = ?1 WHERE id = ?2", params![body, damaged.id.as_str()]).unwrap();
        let new = card(3, None, 500);
        for body in ["damaged", "", &whole[..whole.len() / 2]] {
            put(body);
            assert_eq!(store.behind("iMessage").unwrap(), std::slice::from_ref(&expired.id), "{body:?}");
            // The damaged card's 40 stay, the expired one's would go.
            assert!(store.keep_for(&new.id, "index", &bytes(b'c', 61), "text/html", &mut Pending::default()).is_err(), "{body:?}");
            store.keep_for(&new.id, "index", &bytes(b'c', 60), "text/html", &mut Pending::default()).unwrap();
        }
        with_files(&store, new.clone(), &[("index", bytes(b'c', 60))]).unwrap();
        assert!(store.released(&expired.id).unwrap() && !store.released(&damaged.id).unwrap());
        assert_eq!((store.files(&damaged.id).unwrap().len(), store.files(&new.id).unwrap().len()), (1, 1));
        // Told from a card that is not there; mended, it is as it was.
        assert!(store.get_sure(&damaged.id).unwrap_err().contains("damaged"));
        assert_eq!(store.get_sure(&card(9, None, 0).id), Ok(None));
        put(&whole);
        assert_eq!(store.get_sure(&damaged.id).unwrap().unwrap(), damaged);
        assert_eq!(store.behind("iMessage").unwrap(), [damaged.id.clone(), expired.id.clone()]);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn an_approval_is_spent_once_with_the_card_it_opens() {
        let dir = dir("approval");
        let store = Store::open(&dir).unwrap();
        let ask = AskId::parse("ask_01JD0000000000000000000001").unwrap();
        let thread = ThreadId::parse("thr_01JD0000000000000000000001").unwrap();
        let asked = AskedTerms { title: "Weight".into(), kind: "stat".into(), expires_in_days: Some(7), password: Some(PasswordBy::Agent), replaces_yours: false, preview_hidden: true, already_public: false, keeps_expiry: false };
        store.record_approval(&ask, &thread, "digest", &asked, None, Some("one"), 5).unwrap();
        let kept = store.approval(&ask).unwrap().unwrap();
        assert_eq!((kept.asked, kept.content.as_deref()), (Some(asked), Some("one")));
        assert_eq!(store.approval(&ask).unwrap().unwrap().used_by, None);
        let c = card(1, None, 10);
        store.put_checked(&c, None, Some(&[]), Some(&ask)).unwrap();
        assert_eq!(store.approval(&ask).unwrap().unwrap().used_by, Some(c.id.clone()));
        let other = card(2, None, 10);
        assert_eq!(store.put_checked(&other, None, Some(&[]), Some(&ask)), Err(PutError::ApprovalUsed));
        assert!(store.get(&other.id).unwrap().is_none(), "a refused write keeps nothing");
        // Reopened (a restart): still spent.
        drop(store);
        let store = Store::open(&dir).unwrap();
        assert_eq!(store.approval(&ask).unwrap().unwrap().used_by, Some(c.id.clone()));
        let unknown = AskId::parse("ask_01JD0000000000000000000009").unwrap();
        assert_eq!(store.put_checked(&other, None, Some(&[]), Some(&unknown)), Err(PutError::ApprovalUsed), "not one the gate raised");
        // Those a link opened over: the thread's own for these terms that
        // hold no password, spent with the card, one spent already no fault.
        let more: Vec<AskId> = (2..=4).map(|n| AskId::parse(&format!("ask_01JD000000000000000000000{n}")).unwrap()).collect();
        let asked = AskedTerms { title: "Weight".into(), kind: "stat".into(), expires_in_days: Some(7), password: None, replaces_yours: false, preview_hidden: false, already_public: false, keeps_expiry: false };
        for (ask, terms, at) in [(&more[0], "digest", 7), (&more[1], "digest", 6), (&more[2], "other", 5)] {
            store.record_approval(ask, &thread, terms, &asked, None, Some(if at == 7 { "two" } else { "one" }), at).unwrap();
        }
        let waiting = |n: usize, content: &str| Waiting { ask: more[n].clone(), content: Some(content.into()) };
        assert_eq!(store.bare_approvals(&thread, "digest").unwrap(), [waiting(1, "one"), waiting(0, "two")], "oldest first, none spent, each with its content");
        assert!(store.set_approval_password(&more[0], &ApprovedPassword { hash: "$argon2id$one".into(), command: "c1".into() }).unwrap());
        assert_eq!(store.bare_approvals(&thread, "digest").unwrap(), [waiting(1, "one")], "one with a password is honoured, never passed over");
        assert_eq!(store.others_waiting(&thread, "digest", &ask).unwrap(), [waiting(1, "one"), waiting(0, "two")], "with a password or not, for these terms alone");
        assert_eq!(store.others_waiting(&thread, "digest", &more[1]).unwrap(), [waiting(0, "two")]);
        store.put_over(&other, None, Some(&[]), Word { over: &[more[1].clone(), ask.clone()], ..Word::default() }).unwrap();
        assert_eq!(store.approval(&more[1]).unwrap().unwrap().used_by, Some(other.id.clone()));
        assert_eq!(store.approval(&ask).unwrap().unwrap().used_by, Some(c.id), "spent once");
        // Those whose *Always* was carried out in a scope: on its cards
        // alone, with the answer that said it; none only spent there.
        let atlas = ProjectId::parse("prj_01JD0000000000000000000001").unwrap();
        assert_eq!(store.always_in(None).unwrap(), [], "spent alone turned nothing on");
        store.mark_always(&ask, Some(3)).unwrap();
        store.mark_always(&more[1], Some(8)).unwrap();
        store.mark_always(&more[0], Some(9)).unwrap();
        assert_eq!(store.always_in(None).unwrap(), [(ask.clone(), 3), (more[1].clone(), 8)], "none not spent");
        assert_eq!(store.always_in(Some(&atlas)).unwrap(), []);
        store.put(&Card { project: Some(atlas.clone()), ..other.clone() }, None).unwrap();
        assert_eq!((store.always_in(None).unwrap(), store.always_in(Some(&atlas)).unwrap()), (vec![(ask.clone(), 3)], vec![(more[1].clone(), 8)]));
        store.mark_always(&more[1], None).unwrap();
        assert_eq!(store.always_in(Some(&atlas)).unwrap(), [], "not carried out, after all");
        let _ = std::fs::remove_dir_all(dir);
    }
}
