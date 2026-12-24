//! Wave HM-8b: a Project Discussion's registry summary kept current as its
//! owner moves the conversation on, with no model and no wait.
//!
//! A Discussion registers itself from its first message (`registry::
//! auto_register`), and nothing moves that summary after: `threads_index`
//! and the sibling Discussions' `Recent Discussions` (`SqliteStore::
//! project_pulse`) keep telling Turn 1's first sentence long after the
//! owner turned to something else. Here, after each turn of a Discussion
//! that completed, off the turn's path ([`spawn`]), the hub reads the
//! owner's own messages of the version that runs and, when the summary is
//! due, writes a new one in its place:
//!
//! - **due** ([`plan`]):
//!   - an edit: the running version began (an owner's message edited)
//!     after the last update, and this is its first turn;
//!   - a pivot: at least two substantive owner turns in all, the latest of
//!     them since the last update, with at least [`PIVOT_MIN_TOKENS`]
//!     meaningful words, sharing less than [`PIVOT_OVERLAP`] of them with
//!     the summary it has;
//!   - or [`CADENCE_TURNS`] substantive owner turns since the last update
//!     (never counting Turn 1's own message while the registration is still
//!     the one written from it), when one of them has at least
//!     [`PIVOT_MIN_TOKENS`] meaningful words: the newest such is told, and
//!     a run of short directives (`ship it`, `try again`) never replaces a
//!     topical summary.
//! - **what it says** ([`synthesize`]): that owner message on one line, its
//!   markdown noise taken out; one shorter than [`SHORT_LATEST_CHARS`]
//!   follows the one before it (`previous · latest`) only when the two
//!   share a word or (never for a pivot) the earlier one was said since
//!   the last update too, never a topic just left. Secrets are redacted (`pill_record::redact::
//!   secrets`) before it is cut to [`MAX_REG_DESC_CHARS`], so no part of a
//!   pasted key survives a cut. The same words as now (case and spaces
//!   aside) write nothing.
//! - **written** as the hub's `thread.register` with no title, a
//!   compare-and-set on the revision it read (`expect_revision`): the
//!   record then moves the description alone (the thread's title, who named
//!   it, the registered title, its focus paths and lineage note stay), and
//!   refuses it when someone registered the thread since; such a refresh
//!   is skipped, never retried over the newer registration.
//!
//! Times are compared on the hub's clock: a piece's time is the node's, so
//! each is moved by how far the node's clock runs ahead of the hub's, as
//! the turn's end tells it (that very turn's end mark, by its piece, against
//! the `turn.ended` event's time), before it is compared with the
//! registration's or the memory's. Only a clock ahead is read so: an end
//! mark older than the hub's handling of it (a late reconnect, a reconcile,
//! a hub restarted) tells no clock behind, so an owner's message is never
//! moved later, past an agent's own registration of its turn. A turn ended
//! with nothing run (`turn-ended:{thread}:empty:…`) refreshes nothing.
//!
//! Only a Discussion the member talks in, as the pulse tells them
//! ([`eligible`]): a project's thread in its Hive role, listed as a
//! Discussion (never a hidden hub thread, a routine's run, a helper or one
//! an agent opened and the member never took up), never a contact's
//! conversation nor the owner's assistant thread, not archived, already
//! registered, in a project whose memory is on. Only that Discussion's own
//! transcript is read, only its owner's messages the running version shows
//! (an edited-away message never), only those said since the project's
//! memory came on. What it writes is that thread's own registration, which
//! the record keeps in its project and compartment as it keeps every
//! other: a sealed compartment's summary is read only where its threads
//! may be read.

use std::collections::BTreeSet;

use pill_proto::command::{Command, ThreadRegister};
use pill_proto::event::Cause;
use pill_proto::registry::{RegReason, MAX_REG_DESC_CHARS, REGISTRATION_MOVED};
use pill_proto::transcript::{EntryBody, MessageFrom};
use pill_proto::wire::EntryFrame;
use pill_proto::{Millis, Project, ProjectRole, Rejected, Role, Scope, Thread, ThreadId, ThreadRegistration, ThreadState, ThreadVersion, Workspace, WORKSPACE_KEY};
use pill_record::{SqliteStore, StoreError};

use crate::record::Record;
use crate::transcripts::Transcripts;

/// Substantive owner turns since the registration was last updated that
/// make its summary due, when one of them says enough ([`PIVOT_MIN_TOKENS`]).
pub const CADENCE_TURNS: usize = 4;

/// A latest owner message sharing less than this of its meaningful words
/// with the summary is a pivot ([`overlap`]).
pub const PIVOT_OVERLAP: f64 = 0.20;

/// The fewest meaningful words an owner message has to be told on its own
/// by a pivot or the cadence: a short one says too little to tell.
pub const PIVOT_MIN_TOKENS: usize = 4;

/// An owner message shorter than this, in characters, follows the one
/// before it in the summary, when that one is on its topic.
pub const SHORT_LATEST_CHARS: usize = 40;

/// How many of a Discussion's newest owner messages are read.
const MESSAGES_READ: usize = 64;

/// How many of a thread's newest pieces are looked through, at most, for
/// its owner's messages: a long thread's history is never scanned whole.
pub const PIECES_SCANNED: u64 = 4_000;

/// How long a refresh waits, at most, for a thread's pieces taken but not
/// yet written: [`UNWRITTEN_TRIES`] pauses of [`UNWRITTEN_PAUSE`].
const UNWRITTEN_TRIES: usize = 40;
const UNWRITTEN_PAUSE: std::time::Duration = std::time::Duration::from_millis(50);

/// What joins the earlier message to the latest one.
const JOIN: &str = " · ";

/// One message of the owner's, as the running version shows it, its time
/// on the hub's clock.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OwnerMessage {
    /// Its transcript piece.
    pub seq: u64,
    /// When it was said, on the hub's clock.
    pub at: Millis,
    /// Its words, as sent.
    pub text: String,
}

/// The registration as a refresh read it, and the version the thread runs.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Current<'a> {
    /// Its summary now.
    pub desc: &'a str,
    /// When it was last updated, on the hub's clock.
    pub updated_at: Millis,
    /// Still at its first revision: the one written from Turn 1's message,
    /// which never counts toward the cadence.
    pub first_revision: bool,
    /// The running version, when an owner's message was edited.
    pub edited: Option<Edited>,
}

/// The running version of an edited thread.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Edited {
    /// When it began, on the hub's clock (`ThreadVersion::at`).
    pub at: Millis,
    /// Its first piece; none while its first turn waits.
    pub from: Option<u64>,
}

impl Edited {
    /// The running version of a thread, when it is not the first.
    pub fn of(versions: &[ThreadVersion]) -> Option<Edited> {
        let current = ThreadVersion::current(versions);
        if current <= 1 {
            return None;
        }
        versions.iter().find(|v| v.n == current).map(|v| Edited { at: v.at, from: v.from })
    }
}

/// Why a summary is due.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Trigger {
    Cadence,
    Pivot,
    Edit,
}

/// A summary to write.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Plan {
    pub short_desc: String,
    pub trigger: Trigger,
    /// The piece of the owner message it was made from: what keeps two
    /// refreshes of the same turn one write.
    pub anchor: u64,
}

/// What a refresh came to.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Refreshed {
    /// Not a Discussion this keeps, nothing to read yet, or its
    /// registration moved while it was read.
    Skipped(&'static str),
    /// Read, and nothing is due (or the summary says that already).
    NotDue,
    /// A new summary was written.
    Written(Plan),
}

// ------------------------------------------------------------- the words

/// Words that carry no topic of their own.
const STOPWORDS: &[&str] = &[
    "a", "about", "above", "after", "again", "against", "all", "also", "am", "an", "and", "any", "are", "around", "as", "at", "back", "be",
    "because", "been", "before", "being", "below", "between", "both", "but", "by", "can", "cannot", "could", "did", "does", "doing", "done",
    "down", "during", "each", "either", "else", "even", "ever", "every", "few", "for", "from", "further", "get", "gets", "getting", "give",
    "go", "going", "goes", "got", "had", "has", "have", "having", "he", "her", "here", "hers", "him", "his", "how", "however", "i", "if", "in",
    "into", "is", "it", "its", "itself", "just", "know", "let", "lets", "like", "look", "make", "many", "may", "maybe", "me", "might", "more",
    "most", "much", "must", "my", "need", "needs", "never", "next", "no", "nor", "not", "now", "of", "off", "ok", "okay", "on", "once", "one",
    "only", "or", "other", "our", "ours", "out", "over", "own", "please", "put", "quite", "rather", "really", "same", "see", "she", "should",
    "show", "so", "some", "something", "still", "such", "sure", "take", "tell", "than", "thank", "thanks", "that", "the", "their", "theirs",
    "them", "then", "there", "these", "they", "thing", "things", "think", "this", "those", "though", "through", "to", "too", "try", "under",
    "until", "up", "upon", "us", "use", "very", "via", "want", "wants", "was", "way", "we", "well", "were", "what", "whats", "when", "where",
    "whether", "which", "while", "who", "whom", "why", "will", "with", "within", "without", "would", "yeah", "yes", "yet", "you", "your",
    "yours", "dont", "doesnt", "didnt", "cant", "wont", "isnt", "arent", "im", "ive", "youre", "thats", "theres", "able", "already",
    "anything", "everything", "nothing", "since", "instead", "kind", "lot", "new", "first", "last", "good", "bad", "great",
];

/// Words that only acknowledge or say to go on: a short message of
/// nothing else (`ok`, `sounds good`, `ship it`, `try again`, `do the next
/// one`) is no turn of substance.
const ACKS: &[&str] = &[
    "ok", "okay", "k", "kk", "yes", "yep", "yeah", "yup", "ya", "no", "nope", "nah", "sure", "thanks", "thank", "you", "thx", "ty", "cool",
    "nice", "great", "good", "perfect", "done", "got", "it", "lgtm", "go", "ahead", "sounds", "right", "alright", "fine", "awesome",
    "continue", "proceed", "agreed", "agree", "ack", "noted", "understood", "makes", "sense", "and", "do", "that", "please", "pls", "so",
    "much", "very", "all", "excellent", "amazing", "wow", "hmm", "ah", "oh", "yay", "gg", "np", "kthx", "carry", "on", "keep", "going",
    "ship", "try", "again", "retry", "redo", "next", "one", "the", "now", "then", "same", "more",
];

/// The most words a message that only acknowledges has.
const ACK_MOST_WORDS: usize = 5;

/// A message's words for a summary: the member's own (its attachments'
/// list and block and a dictated message's signature, at its end or before
/// a brief or an ask's context, and a brief's unseen context left out; inline
/// chips read back as plain words), with
/// code blocks, quote and list markers, emphasis and link targets taken
/// out, on one line.
pub fn clean(text: &str) -> String {
    let words = pill_proto::attach::plain_words(&pill_proto::attach::unsigned_member_words(text));
    let mut lines: Vec<String> = Vec::new();
    let mut fenced = false;
    for line in words.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            fenced = !fenced;
            continue;
        }
        if fenced {
            continue;
        }
        let mut rest = trimmed;
        // Heading, quote and list markers, however many.
        loop {
            let before = rest;
            rest = rest.trim_start_matches(['#', '>']).trim_start();
            for bullet in ["- ", "* ", "+ ", "• "] {
                if let Some(after) = rest.strip_prefix(bullet) {
                    rest = after.trim_start();
                }
            }
            let digits = rest.chars().take_while(char::is_ascii_digit).count();
            if digits > 0 && digits <= 3 {
                if let Some(after) = rest[digits..].strip_prefix(". ").or_else(|| rest[digits..].strip_prefix(") ")) {
                    rest = after.trim_start();
                }
            }
            if rest == before {
                break;
            }
        }
        if !rest.is_empty() {
            lines.push(rest.to_owned());
        }
    }
    let joined = lines.join(" ");
    let unlinked = unlink(&joined);
    let plain: String = unlinked.replace("**", "").replace("__", "").replace("~~", "").chars().filter(|ch| *ch != '`').collect();
    one_line(&plain)
}

/// Markdown links `[words](target)` as their words alone, in one pass:
/// each character is looked at a bounded number of times.
fn unlink(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    // Where the `[` of a link that may be open sits in `out`.
    let mut open: Option<usize> = None;
    // No `)` at or after this byte: a `](` there closes nothing.
    let last_paren = text.rfind(')');
    let mut at = 0;
    while let Some(ch) = text[at..].chars().next() {
        match ch {
            '[' => {
                open = Some(out.len());
                out.push(ch);
                at += 1;
            }
            ']' if open.is_some() && text[at + 1..].starts_with('(') && last_paren.is_some_and(|last| last > at + 1) => {
                // The target ends at the next `)`: a link's words stay,
                // its target goes, and reading goes on after it.
                let end = text[at + 2..].find(')').map(|off| at + 2 + off);
                match (open.take(), end) {
                    (Some(start), Some(end)) => {
                        let words = out[start + 1..].to_owned();
                        out.truncate(start);
                        out.push_str(&words);
                        at = end + 1;
                    }
                    _ => {
                        out.push(ch);
                        at += 1;
                    }
                }
            }
            _ => {
                if ch == '\n' || ch == ']' {
                    open = None;
                }
                out.push(ch);
                at += ch.len_utf8();
            }
        }
    }
    out
}

/// Text on one line: every run of whitespace or control characters one
/// space, none at either end.
fn one_line(text: &str) -> String {
    text.split(|ch: char| ch.is_whitespace() || ch.is_control()).filter(|word| !word.is_empty()).collect::<Vec<_>>().join(" ")
}

/// A message's lowercase alphanumeric words, in order; an apostrophe joins
/// its word (`didn't` is `didnt`).
fn words(text: &str) -> Vec<String> {
    let joined: String = text.chars().filter(|ch| !matches!(ch, '\'' | '’')).collect();
    joined.split(|ch: char| !ch.is_alphanumeric()).filter(|word| !word.is_empty()).map(str::to_lowercase).collect()
}

/// A message's meaningful words: alphanumeric, at least three characters,
/// no stopword, a plain plural read as its singular.
pub fn tokens(text: &str) -> BTreeSet<String> {
    words(text)
        .into_iter()
        .filter(|word| word.chars().count() >= 3 && !STOPWORDS.contains(&word.as_str()))
        .map(|word| {
            if word.chars().count() > 4 && word.ends_with('s') && !word.ends_with("ss") {
                word[..word.len() - 1].to_owned()
            } else {
                word
            }
        })
        .collect()
}

/// How much two sets of words share: what they have in common over the
/// smaller of the two (0 when either is empty). The most lenient measure,
/// so a pivot is read only where the words truly part.
pub fn overlap(a: &BTreeSet<String>, b: &BTreeSet<String>) -> f64 {
    let least = a.len().min(b.len());
    if least == 0 {
        return 0.0;
    }
    a.intersection(b).count() as f64 / least as f64
}

/// Whether a message is a slash command: its first word starts with `/`
/// and holds no other (`/compact`, `/model fast`; never a path such as
/// `/Users/x/main.rs fails`).
fn slash_command(text: &str) -> bool {
    let first = text.split_whitespace().next().unwrap_or_default();
    first.starts_with('/') && !first[1..].contains('/')
}

/// Whether a message (as [`clean`] reads it) is one of substance: not
/// empty, not a slash command, and not only a short acknowledgement or a
/// short word to go on (`ok`, `thanks`, `sounds good`, `ship it`).
pub fn substantive(cleaned: &str) -> bool {
    let trimmed = cleaned.trim();
    if trimmed.is_empty() || slash_command(trimmed) {
        return false;
    }
    let all = words(trimmed);
    if all.is_empty() {
        return false;
    }
    !(all.len() <= ACK_MOST_WORDS && all.iter().all(|word| ACKS.contains(&word.as_str())))
}

/// `text` cut to at most `max` characters, at a word where one is near,
/// ending in an ellipsis when cut.
fn clip(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_owned();
    }
    if max == 0 {
        return String::new();
    }
    let head: String = text.chars().take(max - 1).collect();
    let cut = match head.rfind(' ') {
        Some(at) if head[..at].chars().count() * 2 >= max - 1 => &head[..at],
        _ => head.as_str(),
    };
    let mut out = cut.trim_end_matches(|ch: char| ch.is_whitespace() || matches!(ch, ',' | ';' | ':' | '-' | '–' | '—' | '·')).to_owned();
    if out.is_empty() {
        out = head;
    }
    out.push('…');
    out
}

/// What a message says once cleaned and redacted.
fn redacted(cleaned: &str) -> String {
    one_line(&pill_record::redact::secrets(cleaned))
}

/// A summary from an owner message (as [`clean`] reads it), after the one
/// before it when it is short and `previous` is given (the caller gives it
/// only when it is on the same topic); redacted, then cut to
/// [`MAX_REG_DESC_CHARS`]. Empty when there is nothing to tell.
pub fn synthesize(latest: &str, previous: Option<&str>) -> String {
    let latest = redacted(latest);
    if latest.is_empty() {
        return String::new();
    }
    let latest_chars = latest.chars().count();
    if latest_chars < SHORT_LATEST_CHARS {
        if let Some(earlier) = previous.map(redacted).filter(|earlier| !earlier.is_empty()) {
            // A short latest leaves well over a hundred characters for it.
            let room = MAX_REG_DESC_CHARS - latest_chars - JOIN.chars().count();
            return format!("{}{JOIN}{latest}", clip(&earlier, room));
        }
    }
    clip(&latest, MAX_REG_DESC_CHARS)
}

/// Whether a summary says the same as another: case and spaces aside.
fn same_words(a: &str, b: &str) -> bool {
    one_line(a).to_lowercase() == one_line(b).to_lowercase()
}

/// An owner message of substance, read for a plan.
struct Said<'a> {
    message: &'a OwnerMessage,
    words: String,
    tokens: BTreeSet<String>,
}

/// Whether a Discussion's summary is due, and what it says: its owner's
/// messages (the running version's, newest last, their times on the hub's
/// clock) and its registration as read. Pure: the same reading gives the
/// same plan.
pub fn plan(messages: &[OwnerMessage], current: &Current<'_>) -> Option<Plan> {
    let said: Vec<Said<'_>> = messages
        .iter()
        .filter_map(|message| {
            let words = clean(&message.text);
            substantive(&words).then(|| Said { message, tokens: tokens(&words), words })
        })
        .collect();
    let last = said.len().checked_sub(1)?;
    let updated_at = current.updated_at;
    // Said since the last update. Turn 1's own message, which the first
    // revision was written from, never is: it is what the summary says.
    let since_update = |at: usize| said[at].message.at > updated_at && !(current.first_revision && at == 0);
    let since = (0..said.len()).filter(|&at| since_update(at)).count();
    // The first turn of a version begun by an edit since the last update.
    let edited = current.edited.is_some_and(|edited| {
        edited.at > updated_at && edited.from.is_some_and(|from| said.iter().find(|one| one.message.seq >= from).is_some_and(|first| first.message.seq == said[last].message.seq))
    });
    let (trigger, anchor) = if edited {
        (Trigger::Edit, last)
    } else if since >= CADENCE_TURNS {
        // The newest since the update that says enough; none, and a run of
        // short words never replaces the summary.
        let newest = (0..said.len()).rev().find(|&at| since_update(at) && said[at].tokens.len() >= PIVOT_MIN_TOKENS)?;
        (Trigger::Cadence, newest)
    } else {
        let latest = &said[last];
        let pivot = said.len() >= 2 && since_update(last) && latest.tokens.len() >= PIVOT_MIN_TOKENS && overlap(&latest.tokens, &tokens(current.desc)) < PIVOT_OVERLAP;
        if !pivot {
            return None;
        }
        (Trigger::Pivot, last)
    };
    let told = &said[anchor];
    // The message before it joins a short one only on its topic: sharing a
    // word with it, or (by the cadence or an edit) said since the update
    // too. A pivot left what came before: only a shared word joins it.
    let previous = anchor
        .checked_sub(1)
        .filter(|&at| {
            let shares = !said[at].tokens.is_disjoint(&told.tokens);
            match trigger {
                Trigger::Pivot => shares,
                Trigger::Cadence | Trigger::Edit => shares || since_update(at),
            }
        })
        .map(|at| &said[at]);
    let short_desc = synthesize(&told.words, previous.map(|earlier| earlier.words.as_str()));
    if short_desc.is_empty() || same_words(&short_desc, current.desc) {
        return None;
    }
    Some(Plan { short_desc, trigger, anchor: told.message.seq })
}

// ------------------------------------------------------------- who

/// Whether a thread is a Discussion whose summary is kept here: a
/// project's thread in its project's Hive role, listed as a Discussion the
/// member talks in (`SqliteStore::listed_as_discussion`, as the runner's
/// project pulse reads it), not archived, never a contact's conversation
/// nor the owner's assistant thread (nor any the assistant holds), in a
/// project whose memory is on.
/// `remembered_from` is its project's (`Memory::remembered_from`): None
/// while the memory is off.
pub fn eligible(row: &Thread, role: Option<&Role>, remembered_from: Option<Millis>, assistant_thread: Option<&ThreadId>) -> bool {
    let (Some(of), Some(role)) = (&row.project, role) else { return false };
    remembered_from.is_some()
        && row.state != ThreadState::Archived
        && row.assistant.is_none()
        && assistant_thread != Some(&row.id)
        && SqliteStore::listed_as_discussion(row)
        && role.project_role == Some(ProjectRole::Hive)
        && matches!(&role.scope, Scope::Project { project: scoped } if scoped == of)
}

/// The owner's messages of the version a thread runs, said since its
/// project's memory came on, newest last, each time moved onto the hub's
/// clock: `skew` is how far the node's clock runs ahead of the hub's
/// ([`skew_of`], never below zero). A message is read only when both its
/// own time and its time on the hub's clock are at or after
/// `remembered_from`: never one Memory's own read (`Transcripts::
/// read_since`, on the piece's time) leaves out, whatever skew is given.
pub fn owner_messages(pieces: &[EntryFrame], versions: &[ThreadVersion], remembered_from: Millis, skew: i64) -> Vec<OwnerMessage> {
    let current = ThreadVersion::current(versions);
    pieces
        .iter()
        .filter(|piece| ThreadVersion::shows(versions, current, piece.seq))
        .filter(|piece| piece.at >= remembered_from && piece.at.saturating_sub(skew) >= remembered_from)
        .filter_map(|piece| match &piece.entry {
            Some(EntryBody::Message { from: MessageFrom::Member { .. }, text, .. }) => Some(OwnerMessage { seq: piece.seq, at: piece.at.saturating_sub(skew), text: text.clone() }),
            _ => None,
        })
        .collect()
}

/// How far a node's clock runs ahead of the hub's: the time the ended
/// turn's own end mark says, against the hub's time of that turn's end.
/// None known: none. Never below zero: an end mark older than the hub's
/// handling of it is as often a late handling (a reconnect, a reconcile, a
/// hub restarted or updated) as a clock behind, and reading it as a clock
/// behind would move the owner's messages later, past an agent's own
/// registration made while the turn ran.
pub fn skew_of(end_mark_at: Option<Millis>, ended_at: Millis) -> i64 {
    end_mark_at.map_or(0, |at| at.saturating_sub(ended_at).max(0))
}

/// The transcript piece of a completed turn's end mark, as the `turn.ended`
/// event's cause tells it: `turn-ended:{thread}:{seq}`, the end the node
/// wrote. None for any other end (`turn-ended:{thread}:empty:{rev}`, a
/// turn that ran nothing), another thread's, or a cause no command's.
pub fn ended_seq(cause: &Cause, thread: &ThreadId) -> Option<u64> {
    let Cause::Command { id } = cause else { return None };
    let seq = id.strip_prefix(&format!("turn-ended:{thread}:"))?;
    if seq.is_empty() || !seq.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    seq.parse().ok()
}

// ------------------------------------------------------------- doing it

/// What the record says of a thread, for a refresh.
struct Read {
    row: Thread,
    reg: ThreadRegistration,
    remembered_from: Millis,
}

fn read_thread(store: &SqliteStore, thread: &ThreadId) -> Result<Result<Read, &'static str>, StoreError> {
    let Some(row) = store.find::<Thread>(thread.as_str())? else { return Ok(Err("no such thread")) };
    let role = match &row.role {
        Some(role) => store.find::<Role>(role.as_str())?,
        None => None,
    };
    let project = match &row.project {
        Some(project) => store.find::<Project>(project.as_str())?,
        None => None,
    };
    let assistant_thread = store.find::<Workspace>(WORKSPACE_KEY)?.and_then(|workspace| workspace.assistant_thread);
    let remembered = project.as_ref().and_then(|project| project.settings.memory.remembered_from());
    if !eligible(&row, role.as_ref(), remembered, assistant_thread.as_ref()) {
        return Ok(Err("not a Discussion kept here, or its project's memory is off"));
    }
    let Some(remembered_from) = remembered else { return Ok(Err("its project's memory is off")) };
    let Some(reg) = store.registration(thread)? else { return Ok(Err("not registered")) };
    Ok(Ok(Read { row, reg, remembered_from }))
}

async fn read(record: &Record, thread: &ThreadId) -> Result<Result<Read, &'static str>, String> {
    let id = thread.clone();
    record.read(move |store| read_thread(store, &id)).await.map_err(|why| format!("{why:?}"))
}

/// A digest of what is written, for its command's id: the same plan of the
/// same turn is one command, however often it is tried.
fn digest(parts: &[&str]) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for part in parts {
        for byte in part.bytes().chain(std::iter::once(0)) {
            hash ^= u64::from(byte);
            hash = hash.wrapping_mul(0x0100_0000_01b3);
        }
    }
    hash
}

/// Keeps a Discussion's summary current after a turn of it completed
/// ([`plan`]), and says what it came to. `ended_at` is the hub's time of
/// that turn's end (the `turn.ended` event's), `end_seq` the piece of its
/// end mark ([`ended_seq`]). Reads the record, then the thread's transcript
/// and plans off the async threads; writes only a due summary that says
/// something new, and only over the registration it read.
pub async fn refresh(record: &Record, transcripts: &Transcripts, thread: &ThreadId, ended_at: Millis, end_seq: u64) -> Result<Refreshed, String> {
    if let Err(why) = read(record, thread).await? {
        return Ok(Refreshed::Skipped(why));
    }
    // What the node said last may still wait to be written: read once it
    // is on disk, or as it stands after a short wait.
    for _ in 0..UNWRITTEN_TRIES {
        if !transcripts.unwritten(thread) {
            break;
        }
        tokio::time::sleep(UNWRITTEN_PAUSE).await;
    }
    // Read again after the wait: an edit or a registration made in it is
    // never missed.
    let Read { row, reg, remembered_from } = match read(record, thread).await? {
        Ok(read) => read,
        Err(why) => return Ok(Refreshed::Skipped(why)),
    };
    let (kept, id, desc, updated_at, first_revision) = (transcripts.clone(), thread.clone(), reg.current_desc.clone(), reg.updated_at, reg.revision_count == 1);
    let planned = tokio::task::spawn_blocking(move || -> Result<Option<Option<Plan>>, String> {
        let pieces = kept.member_messages(&id, MESSAGES_READ, PIECES_SCANNED)?;
        // That turn's own end mark, never an earlier turn's: not on disk
        // yet, no skew is read.
        let skew = skew_of(kept.turn_end_at(&id, end_seq)?, ended_at);
        let messages = owner_messages(&pieces, &row.versions, remembered_from, skew);
        if messages.is_empty() {
            return Ok(None);
        }
        let current = Current { desc: &desc, updated_at, first_revision, edited: Edited::of(&row.versions) };
        Ok(Some(plan(&messages, &current)))
    })
    .await
    .map_err(|why| why.to_string())??;
    let plan = match planned {
        None => return Ok(Refreshed::Skipped("no owner messages")),
        Some(None) => return Ok(Refreshed::NotDue),
        Some(Some(plan)) => plan,
    };
    let command = Command::ThreadRegister(ThreadRegister {
        thread: Some(thread.clone()),
        // No title: the record moves the description alone
        // (`registry::register`).
        title: String::new(),
        short_desc: plan.short_desc.clone(),
        focus_paths: None,
        lineage_note: None,
        reason: Some(RegReason::Update),
        expect_revision: Some(reg.revision_count),
    });
    let key = format!("discussion-refresh:{thread}:{}:{}:{:016x}", reg.revision_count, plan.anchor, digest(&[&plan.short_desc]));
    match record.hub(key, command).await {
        Ok(_) => Ok(Refreshed::Written(plan)),
        // Registered since it was read: the newer registration stands.
        Err(Rejected::Invalid { reason }) if reason.starts_with(REGISTRATION_MOVED) => Ok(Refreshed::Skipped("registration moved")),
        Err(why) => Err(format!("{why:?}")),
    }
}

/// [`refresh`] in the background, after a Discussion's turn completed at
/// `ended_at` (the hub's time) with its end mark at piece `end_seq`: never
/// holding the turn, the next one or a reply. What fails is logged.
pub fn spawn(record: Record, transcripts: Transcripts, thread: ThreadId, ended_at: Millis, end_seq: u64) {
    tokio::spawn(async move {
        if let Err(why) = refresh(&record, &transcripts, &thread, ended_at, end_seq).await {
            eprintln!("pill-hub: the summary of Discussion {thread} was not kept current: {why}");
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn said(seq: u64, at: Millis, text: &str) -> OwnerMessage {
        OwnerMessage { seq, at, text: text.into() }
    }

    /// A registration past its first revision, last updated at `updated_at`.
    fn now(desc: &str, updated_at: Millis) -> Current<'_> {
        Current { desc, updated_at, first_revision: false, edited: None }
    }

    /// A dictated message is read as its words: its signature never makes a spoken "ok" a turn of substance, nor
    /// words of the summary.
    #[test]
    fn a_dictated_messages_signature_is_no_words_of_a_summary() {
        use pill_proto::attach::DICTATION_SIGNATURE;
        let ok = format!("ok\n\n{DICTATION_SIGNATURE}");
        assert_eq!(clean(&ok), "ok");
        assert!(!substantive(&clean(&ok)), "a spoken ok is still only an ok");
        let spoken = format!("move the postgres migrations to the eu tenants\n\n{DICTATION_SIGNATURE}");
        assert!(!clean(&spoken).contains("dictation"));
        // Many spoken acknowledgements since the update plan nothing.
        let messages: Vec<OwnerMessage> = (1..=8).map(|n| said(n, 100 + n as Millis, &ok)).collect();
        assert!(plan(&messages, &now("Plan the postgres migrations for the EU tenants", 50)).is_none());
    }

    /// A dictated message opened with a brief, or about an ask, is signed before that brief or context: its summary
    /// words are the member's and the brief's or context's, never the signature between them.
    #[test]
    fn a_dictated_brief_or_asks_signature_is_no_words_of_a_summary() {
        use pill_proto::attach::DICTATION_SIGNATURE;
        let briefed = format!("hook up linear\n\n{DICTATION_SIGNATURE}\n\nBrief: plugin, Linear\nConnect it to the project.");
        assert_eq!(clean(&briefed), "hook up linear Brief: plugin, Linear Connect it to the project.");
        let about = format!(
            "not yet, wait for QA\n\n{DICTATION_SIGNATURE}\n\nAbout the ask \u{201c}Ship the release?\u{201d} (ask_01JD0000000000000000000001):\n- Ship it now?"
        );
        let words = clean(&about);
        assert!(words.starts_with("not yet, wait for QA About the ask"), "{words}");
        assert!(!words.contains("dictation"), "{words}");
        // Typed, the same words read the same.
        assert_eq!(clean("hook up linear\n\nBrief: plugin, Linear\nConnect it to the project."), clean(&briefed));
    }

    #[test]
    fn tokens_drop_stopwords_short_words_and_plain_plurals() {
        let got = tokens("Let's plan the Postgres migrations for the EU tenants, OK?");
        // A plain plural is read as its singular (`postgres` too: both
        // sides of a comparison are read the same way).
        let want: BTreeSet<String> = ["plan", "postgre", "migration", "tenant"].into_iter().map(String::from).collect();
        assert_eq!(got, want);
        assert!(tokens("ok thanks, yes please").is_empty());
        assert!(tokens("class access").contains("class"), "a double s is no plural");
        // An apostrophe joins its word, either kind.
        assert!(tokens("didn't, doesn’t, can't").is_empty(), "{:?}", tokens("didn't, doesn’t, can't"));
        assert_eq!(tokens("the tenants' schema"), tokens("the tenants schema"));
    }

    #[test]
    fn overlap_is_shared_over_the_smaller_and_zero_when_empty() {
        let a = tokens("postgres migration tenants schema");
        let b = tokens("postgres migration rollout");
        assert!((overlap(&a, &b) - 2.0 / 3.0).abs() < 1e-9);
        assert_eq!(overlap(&a, &BTreeSet::new()), 0.0);
        assert_eq!(overlap(&tokens("pricing tiers annual plan"), &tokens("postgres migration tenants")), 0.0);
    }

    #[test]
    fn trivial_acknowledgements_directives_and_commands_are_no_substance() {
        for trivial in [
            "ok", "OK!", "yes", "thanks", "Thank you!", "sure", "k", "cool", "sounds good", "ok go ahead", "👍", "", "   ", "/compact", "/model fast",
            "ship it", "Try again", "do the next one", "go ahead", "continue", "proceed", "ok, ship it!",
        ] {
            assert!(!substantive(&clean(trivial)), "{trivial:?}");
        }
        for real in [
            "Go ahead and deploy the gateway", "Price the annual plan", "ok but use Postgres not MySQL", "yes, and move the billing cron to Fridays",
            "/Users/x/main.rs fails to build", "ship the pricing page to staging",
        ] {
            assert!(substantive(&clean(real)), "{real:?}");
        }
    }

    #[test]
    fn markdown_noise_is_taken_out_on_one_line() {
        let text = "## Plan\n- **Move** the `billing` cron\n> to [Fridays](https://example.com/x)\n```rust\nfn secret() {}\n```\n1. then ship";
        assert_eq!(clean(text), "Plan Move the billing cron to Fridays then ship");
        assert_eq!(unlink("see [a](x) and [b] and [c](y) ]( no"), "see a and [b] and c ]( no");
        assert_eq!(unlink("[outer [inner](t) tail"), "[outer inner tail");
        assert_eq!(unlink("no paren [here]( at all"), "no paren [here]( at all");
        // Many brackets: one pass, the same words.
        let many = "[".repeat(20_000) + "](x)";
        assert_eq!(unlink(&many), "[".repeat(19_999));
    }

    #[test]
    fn a_short_message_follows_the_one_before_only_when_given() {
        let long = "Draft the pricing page copy for the three tiers and the annual discount";
        assert_eq!(synthesize(long, None), long);
        assert_eq!(synthesize(long, Some("Pick the database")), long, "a long one is told alone");
        assert_eq!(synthesize("Also EU only", Some(long)), format!("{long} · Also EU only"));
        assert_eq!(synthesize("Also EU only", None), "Also EU only");
        assert_eq!(synthesize("", Some(long)), "");
    }

    #[test]
    fn a_summary_is_one_line_within_its_limit_cut_at_a_word() {
        let long = "word ".repeat(100);
        let out = synthesize(&long, None);
        assert!(out.chars().count() <= MAX_REG_DESC_CHARS, "{}", out.chars().count());
        assert!(out.ends_with('…') && !out.contains("  ") && !out.contains('\n'), "{out}");
        // A long earlier message is cut to leave the short latest whole.
        let joined = synthesize("Then ship it", Some(&long));
        assert!(joined.chars().count() <= MAX_REG_DESC_CHARS && joined.ends_with(" · Then ship it"), "{joined}");
        // Many bytes, few characters: counted in characters.
        let wide = "漢字🙂 ".repeat(80);
        assert!(synthesize(&wide, None).chars().count() <= MAX_REG_DESC_CHARS);
    }

    #[test]
    fn secrets_pasted_by_the_owner_never_reach_the_summary() {
        let gh = format!("ghp_{}", "a1B2c3D4e5F6g7H8i9J0".repeat(2));
        let sk = format!("sk-{}", "Zx9Yw8Vu7Ts6Rq5Po4Nm3".repeat(2));
        let messages = [
            said(1, 10, "Set up the deploy pipeline for the gateway service"),
            said(2, 20, &format!("Rotate the GitHub token {gh} and the OpenAI key {sk} in the vault today")),
        ];
        let plan = plan(&messages, &now("Set up the deploy pipeline for the gateway service", 15)).expect("a pivot");
        assert!(!plan.short_desc.contains(&gh) && !plan.short_desc.contains("ghp_a1B2"), "{}", plan.short_desc);
        assert!(!plan.short_desc.contains(&sk) && !plan.short_desc.contains("sk-Zx9"), "{}", plan.short_desc);
        assert!(plan.short_desc.contains("[redacted token]"), "{}", plan.short_desc);
        let bearer = synthesize("Call the API with Authorization: Bearer abcDEF123456ghiJKL789mnoPQR and report back", None);
        assert!(!bearer.contains("abcDEF123456"), "{bearer}");
        // Redacted before it is cut: a key at the very end leaves no part.
        let tail = format!("{} {gh}", "word ".repeat(34));
        assert!(!synthesize(&tail, None).contains("ghp_"));
    }

    #[test]
    fn four_substantive_turns_since_the_update_make_it_due() {
        let desc = "Plan the Postgres migration for the EU tenants";
        let mut messages = vec![said(1, 5, desc)];
        // Turns on the same topic, and acknowledgements that do not count.
        for (n, text) in ["Postgres migration: start with the EU tenants schema", "ok", "Postgres migration: then the tenants data copy", "ship it"].iter().enumerate() {
            messages.push(said(2 + n as u64, 20 + n as i64, text));
        }
        assert_eq!(plan(&messages, &now(desc, 10)), None, "two substantive turns since: not yet");
        messages.push(said(9, 40, "Postgres migration: verify EU tenants row counts after the copy"));
        assert_eq!(plan(&messages, &now(desc, 10)), None, "three: not yet");
        messages.push(said(10, 50, "Postgres migration: cut the EU tenants over on Friday"));
        let due = plan(&messages, &now(desc, 10)).expect("four since the update");
        assert_eq!(due.trigger, Trigger::Cadence);
        assert_eq!(due.anchor, 10);
        assert_eq!(due.short_desc, "Postgres migration: cut the EU tenants over on Friday");
        // Nothing new since the update: none.
        assert_eq!(plan(&messages, &now(desc, 60)), None);
    }

    #[test]
    fn turn_ones_own_message_never_counts_toward_the_cadence() {
        let desc = "Plan the Postgres migration for the EU tenants";
        // Registered from Turn 1 at its queueing, its piece written after.
        let mut messages = vec![said(1, 11, desc)];
        let first = Current { desc, updated_at: 10, first_revision: true, edited: None };
        for (n, text) in ["Postgres migration: start with the EU tenants schema", "Postgres migration: then the tenants data copy", "Postgres migration: verify the EU tenants row counts"].iter().enumerate() {
            messages.push(said(2 + n as u64, 20 + n as i64, text));
        }
        assert_eq!(plan(&messages, &first), None, "three after Turn 1: not yet");
        assert!(plan(&messages, &now(desc, 10)).is_some(), "past the first revision, Turn 1's would count");
        messages.push(said(9, 40, "Postgres migration: cut the EU tenants over on Friday"));
        assert_eq!(plan(&messages, &first).map(|p| p.trigger), Some(Trigger::Cadence), "four after Turn 1");
    }

    #[test]
    fn a_cadence_of_short_words_never_replaces_a_topical_summary() {
        let desc = "Plan the Postgres migration for the EU tenants";
        let messages = [
            said(1, 5, desc),
            said(2, 20, "What about index rebuild?"),
            said(3, 21, "Run it on staging"),
            said(4, 22, "And then prod"),
            said(5, 23, "Watch the replicas"),
        ];
        assert_eq!(plan(&messages, &now(desc, 10)), None, "none of the four says enough");
        // One that says enough among them is the one told, not the latest.
        let mut more = messages.to_vec();
        more[1] = said(2, 20, "Rebuild the tenants indexes before the Postgres cutover");
        let due = plan(&more, &now(desc, 10)).expect("due");
        assert_eq!((due.trigger, due.anchor), (Trigger::Cadence, 2));
        assert_eq!(due.short_desc, "Rebuild the tenants indexes before the Postgres cutover");
    }

    #[test]
    fn a_pivot_makes_it_due_at_once_but_never_on_the_turn_already_told() {
        let desc = "Plan the Postgres migration for the EU tenants";
        let first = said(1, 5, desc);
        // One turn alone: never a pivot.
        assert_eq!(plan(std::slice::from_ref(&first), &now("Something else entirely about pricing", 1)), None);
        let pivot = said(3, 20, "Draft the pricing page copy for the three tiers and annual discount");
        let due = plan(&[first.clone(), pivot.clone()], &now(desc, 10)).expect("a pivot");
        assert_eq!(due.trigger, Trigger::Pivot);
        assert_eq!(due.short_desc, pivot.text);
        // Written: the same turn, read again after the update, is not again.
        assert_eq!(plan(&[first.clone(), pivot.clone()], &now(&due.short_desc, 25)), None);
        // Nor when the pivot was said before the last update.
        assert_eq!(plan(&[first.clone(), pivot.clone()], &now(desc, 30)), None);
        // A related turn is no pivot.
        let related = said(4, 40, "Postgres migration: the EU tenants go first, then the rest");
        assert_eq!(plan(&[first.clone(), related], &now(desc, 10)), None);
        // A short new turn says too little to tell.
        assert_eq!(plan(&[first.clone(), said(5, 50, "Pricing now")], &now(desc, 10)), None);
        // An acknowledgement after a pivot neither hides it nor counts.
        let due = plan(&[first, pivot.clone(), said(6, 60, "ok")], &now(desc, 10)).expect("the pivot still");
        assert_eq!((due.short_desc.as_str(), due.anchor), (pivot.text.as_str(), 3));
    }

    #[test]
    fn a_short_pivot_never_carries_the_topic_it_left() {
        let desc = "Plan the Postgres migration for the EU tenants";
        let short = said(2, 20, "Pricing page copy for tiers now");
        let due = plan(&[said(1, 5, desc), short.clone()], &now(desc, 10)).expect("a pivot");
        assert_eq!(due.short_desc, short.text, "Turn 1's topic is left behind");
        // On its topic, the one before joins it: sharing a word.
        let before = said(1, 5, "Draft the pricing page for the launch");
        let due = plan(&[before.clone(), short.clone()], &now(desc, 10)).expect("a pivot");
        assert_eq!(due.short_desc, format!("{} · {}", before.text, short.text));
        // Said since the update too, but sharing no word: a pivot leaves it.
        let since = said(1, 15, "Billing cron moves to Fridays");
        let due = plan(&[since, short.clone()], &now(desc, 10)).expect("a pivot");
        assert_eq!(due.short_desc, short.text, "never `old topic · new pivot`");
    }

    #[test]
    fn a_short_pivot_after_another_turn_since_the_update_is_told_alone() {
        let desc = "Plan the Postgres migration for the EU tenants";
        let old = said(2, 15, "Postgres migration: verify row counts");
        let short = said(3, 20, "Pricing page copy for tiers now");
        let due = plan(&[said(1, 5, desc), old.clone(), short.clone()], &now(desc, 10)).expect("a pivot");
        assert_eq!((due.trigger, due.short_desc.as_str()), (Trigger::Pivot, short.text.as_str()));
        assert!(!due.short_desc.contains("Postgres"), "{}", due.short_desc);
        // A short pivot sharing a word with the turn before it joins it.
        let related = said(2, 15, "Pricing tiers for the launch page");
        let due = plan(&[said(1, 5, desc), related.clone(), short.clone()], &now(desc, 10)).expect("a pivot");
        assert_eq!((due.trigger, due.short_desc), (Trigger::Pivot, format!("{} · {}", related.text, short.text)));
    }

    #[test]
    fn by_the_cadence_a_short_turn_still_follows_one_said_since_the_update() {
        let desc = "Plan the Postgres migration for the EU tenants";
        let mut messages = vec![said(1, 5, desc)];
        for (n, text) in ["Postgres migration: start with the EU tenants schema", "Postgres migration: then the tenants data copy", "Billing cron moves to Fridays"].iter().enumerate() {
            messages.push(said(2 + n as u64, 20 + n as i64, text));
        }
        let short = said(9, 40, "Pricing page copy for tiers now");
        messages.push(short.clone());
        let due = plan(&messages, &now(desc, 10)).expect("four since the update");
        assert_eq!((due.trigger, due.short_desc), (Trigger::Cadence, format!("Billing cron moves to Fridays · {}", short.text)));
    }

    #[test]
    fn an_edit_since_the_update_makes_its_first_turn_due() {
        let desc = "Plan the Postgres migration for the EU tenants and the US ones";
        let edited = Edited { at: 30, from: Some(8) };
        // The member corrected the message the summary was told from: much
        // the same words, so no pivot, but due all the same.
        let messages = [said(8, 31, "Plan the Postgres migration for the EU tenants only")];
        let current = Current { desc, updated_at: 20, first_revision: false, edited: Some(edited) };
        let due = plan(&messages, &current).expect("the edit");
        assert_eq!((due.trigger, due.short_desc.as_str()), (Trigger::Edit, "Plan the Postgres migration for the EU tenants only"));
        assert_eq!(plan(&messages, &Current { edited: None, ..current }), None, "unedited: no pivot");
        // An edit before the update, or a later turn of the version: not.
        assert_eq!(plan(&messages, &Current { updated_at: 40, ..current }), None);
        let later = [messages[0].clone(), said(12, 50, "Postgres migration: the EU tenants first")];
        assert_eq!(plan(&later, &current), None);
        // An edit that changes nothing told writes nothing.
        assert_eq!(plan(&[said(8, 31, desc)], &current), None);
    }

    #[test]
    fn the_same_words_as_now_write_nothing() {
        let desc = "Draft the pricing page copy for the annual plan";
        let mut messages: Vec<OwnerMessage> = (0..3).map(|n| said(n + 1, 20 + n as i64, "Pricing page: the three tiers and their copy")).collect();
        messages.push(said(4, 30, "draft the  PRICING page copy for the annual   plan"));
        // Due by cadence, but it would say what the summary says already.
        assert_eq!(plan(&messages, &now(desc, 10)), None);
        assert!(plan(&messages, &now("Something else", 10)).is_some(), "due all the same");
    }

    const PROJECT: &str = "prj_01JD0000000000000000000001";
    const HIVE: &str = "rol_01JD0000000000000000000001";

    fn row(origin: serde_json::Value, more: serde_json::Value) -> Thread {
        let mut row = serde_json::json!({ "id": "thr_01JD0000000000000000000001", "title": "A thread", "state": "warm", "origin": origin, "rev": 0, "created_rev": 0, "project": PROJECT, "role": HIVE });
        for (key, value) in more.as_object().cloned().unwrap_or_default() {
            row[key] = value;
        }
        serde_json::from_value(row).unwrap()
    }

    fn role(project_role: Option<&str>, project: &str) -> Role {
        let mut row = serde_json::json!({ "id": HIVE, "scope": { "kind": "project", "project": project }, "name": "x", "rev": 0, "created_rev": 0 });
        if let Some(r) = project_role {
            row["project_role"] = serde_json::json!(r);
        }
        serde_json::from_value(row).unwrap()
    }

    #[test]
    fn only_a_members_discussion_in_a_remembering_project_is_kept() {
        let member = serde_json::json!({ "kind": "member", "member": "mem_01JD0000000000000000000001" });
        let hive = role(Some("hive"), PROJECT);
        let talk = row(member.clone(), serde_json::json!({}));
        assert!(eligible(&talk, Some(&hive), Some(0), None));
        // Its project's memory off: never.
        assert!(!eligible(&talk, Some(&hive), None, None));
        // Another role, or a Hive role of another project, or none.
        assert!(!eligible(&talk, Some(&role(Some("workhorse"), PROJECT)), Some(0), None));
        assert!(!eligible(&talk, Some(&role(None, PROJECT)), Some(0), None));
        assert!(!eligible(&talk, Some(&role(Some("hive"), "prj_01JD0000000000000000000002")), Some(0), None));
        assert!(!eligible(&talk, None, Some(0), None));
        // Outside any project.
        assert!(!eligible(&row(member.clone(), serde_json::json!({ "project": null })), Some(&hive), Some(0), None));
        // Archived.
        assert!(!eligible(&row(member.clone(), serde_json::json!({ "state": "archived" })), Some(&hive), Some(0), None));
        // A helper of a Discussion (its parent's Hive role and project).
        let helper = row(member.clone(), serde_json::json!({ "parent": { "thread": "thr_01JD0000000000000000000002", "as": "helper" } }));
        assert!(!eligible(&helper, Some(&hive), Some(0), None));
        // One an agent opened, the member never took up; a hidden check-in;
        // a routine's run.
        let opened = row(serde_json::json!({ "kind": "thread", "thread": "thr_01JD0000000000000000000002" }), serde_json::json!({}));
        assert!(!eligible(&opened, Some(&hive), Some(0), None));
        let hidden = row(serde_json::json!({ "kind": "hub", "why": "check in", "hidden": true }), serde_json::json!({}));
        assert!(!eligible(&hidden, Some(&hive), Some(0), None));
        // The owner's assistant thread, and a contact's conversation.
        assert!(!eligible(&talk, Some(&hive), Some(0), Some(&talk.id)));
        let contact = row(
            member,
            serde_json::json!({ "assistant": { "session_context": "message_assistant", "contact_id": "ctc_01JD0000000000000000000001", "contact_name": "Sam", "contact_tier": "trusted", "line": "imessage" } }),
        );
        assert!(contact.contact_conversation(), "{:?}", contact.assistant);
        assert!(!eligible(&contact, Some(&hive), Some(0), None));
    }

    fn piece(seq: u64, at: Millis, entry: EntryBody) -> EntryFrame {
        EntryFrame { thread: "thr_01ARZ3NDEKTSV4RRFFQ69G5FAV".parse().unwrap(), seq, at, block: seq, open: false, entry: Some(entry), detail: None, turn: None, ask: None, retract: false }
    }

    fn message(from: MessageFrom, text: &str) -> EntryBody {
        EntryBody::Message { from, text: text.into(), mentions: Vec::new(), files: Vec::new(), via: None, in_app: false, via_from: None, sender_name: None, attached: None }
    }

    #[test]
    fn only_the_owners_messages_of_the_running_version_since_memory_came_on() {
        let member = MessageFrom::Member { member: "mem_01ARZ3NDEKTSV4RRFFQ69G5FAV".parse().unwrap() };
        let thread = MessageFrom::Thread { thread: "thr_01ARZ3NDEKTSV4RRFFQ69G5FAV".parse().unwrap() };
        let pieces = [
            piece(1, 5, message(member.clone(), "Before memory came on")),
            piece(2, 15, message(member.clone(), "Write the intro")),
            piece(3, 16, EntryBody::Text { text: "Here it is".into() }),
            piece(4, 17, message(thread, "A peer's words")),
            piece(5, 18, message(member.clone(), "Draft the notes (edited away)")),
            piece(9, 30, message(member, "Draft the notes for 4.2")),
        ];
        let versions = [
            ThreadVersion { n: 1, parent: 0, edited: None, from: Some(0), until: Some(8), message: None, text: String::new(), by: None, at: 0 },
            ThreadVersion { n: 2, parent: 1, edited: Some(5), from: Some(9), until: None, message: None, text: String::new(), by: None, at: 25 },
        ];
        let got: Vec<String> = owner_messages(&pieces, &versions, 10, 0).into_iter().map(|m| m.text).collect();
        assert_eq!(got, ["Write the intro", "Draft the notes for 4.2"]);
        // No versions: every piece shows.
        assert_eq!(owner_messages(&pieces, &[], 0, 0).len(), 4);
        assert_eq!(Edited::of(&versions), Some(Edited { at: 25, from: Some(9) }));
        assert_eq!(Edited::of(&versions[..1]), None);
    }

    #[test]
    fn never_a_message_memorys_own_read_leaves_out_whatever_the_skew() {
        let member = MessageFrom::Member { member: "mem_01ARZ3NDEKTSV4RRFFQ69G5FAV".parse().unwrap() };
        let pieces = [piece(1, 5, message(member.clone(), "Said before memory came on")), piece(2, 12, message(member, "Said just after it came on"))];
        let texts = |skew: i64| owner_messages(&pieces, &[], 10, skew).into_iter().map(|m| m.text).collect::<Vec<_>>();
        // A piece's own time before `remembered_from`: never read, even
        // were a skew below zero given to move it later.
        assert_eq!(texts(-10), ["Said just after it came on"]);
        assert_eq!(texts(-1_000_000), ["Said just after it came on"]);
        assert_eq!(texts(0), ["Said just after it came on"]);
        // Its time on the hub's clock before `remembered_from`: not read.
        assert!(texts(5).is_empty(), "{:?}", texts(5));
        assert_eq!(texts(2), ["Said just after it came on"]);
    }

    #[test]
    fn the_ended_turns_own_end_mark_is_read_by_its_piece() {
        let thread: ThreadId = "thr_01ARZ3NDEKTSV4RRFFQ69G5FAV".parse().unwrap();
        let other: ThreadId = "thr_01ARZ3NDEKTSV4RRFFQ69G5FAW".parse().unwrap();
        let by = |id: String| Cause::Command { id };
        assert_eq!(ended_seq(&by(format!("turn-ended:{thread}:42")), &thread), Some(42));
        assert_eq!(ended_seq(&by(format!("turn-ended:{thread}:0")), &thread), Some(0));
        // A turn that ran nothing: no end mark to read, no refresh.
        assert_eq!(ended_seq(&by(format!("turn-ended:{thread}:empty:17")), &thread), None);
        // Another thread's, another kind of end, or not a number cleanly.
        assert_eq!(ended_seq(&by(format!("turn-ended:{other}:42")), &thread), None);
        for id in [
            format!("turn-ended:{thread}:held-stop:9"),
            format!("turn-ended:{thread}:resume-stop:9"),
            format!("turn-ended:{thread}:"),
            format!("turn-ended:{thread}:+42"),
            format!("turn-ended:{thread}:42:x"),
            format!("turn-ended:{thread}:99999999999999999999999"),
            format!("turn-wanted:{thread}:42"),
            "turn-ended:42".to_owned(),
        ] {
            assert_eq!(ended_seq(&by(id.clone()), &thread), None, "{id}");
        }
        assert_eq!(ended_seq(&Cause::Tick, &thread), None);
    }

    #[test]
    fn a_nodes_clock_is_read_on_the_hubs() {
        assert_eq!(skew_of(None, 1_000), 0, "no end mark: none");
        assert_eq!(skew_of(Some(61_000), 1_000), 60_000, "ahead");
        // An end mark older than the hub's handling of it: no skew.
        assert_eq!(skew_of(Some(1_000), 61_000), 0, "behind, or handled late: none");
        assert_eq!(skew_of(Some(40_000), 75_000), 0, "handled 35s late: none");
        assert_eq!(skew_of(Some(i64::MIN), i64::MAX), 0);
        assert_eq!(skew_of(Some(i64::MAX), i64::MIN), i64::MAX);
        let member = MessageFrom::Member { member: "mem_01ARZ3NDEKTSV4RRFFQ69G5FAV".parse().unwrap() };
        let desc = "Plan the Postgres migration for the EU tenants";
        let pivot = "Draft the pricing page copy for the three tiers and annual discount";
        let agents = "The agent's own words of what it does";
        // On the hub's clock: Turn 1 at 100000, an agent registers at
        // 102000 while the pivot's turn runs (its message at 101500), and
        // the turn ends at 103000.
        let base = 100_000;
        for skew in [60_000, 0] {
            let pieces = [piece(1, base + 1_000 + skew, message(member.clone(), desc)), piece(2, base + 1_500 + skew, message(member.clone(), pivot))];
            let read = owner_messages(&pieces, &[], 0, skew_of(Some(base + 3_000 + skew), base + 3_000));
            assert_eq!(read.iter().map(|m| m.at).collect::<Vec<_>>(), [base + 1_000, base + 1_500], "skew {skew}");
            // The agent's registration is newer than the pivot: it stands.
            assert_eq!(plan(&read, &now(agents, base + 2_000)), None, "skew {skew}");
            // Registered before the pivot: due.
            assert!(plan(&read, &now(desc, base + 1_200)).is_some(), "skew {skew}");
        }
        // A node's clock behind by a minute reads as none: its messages are
        // never moved later, so the agent's registration still stands.
        let behind = [piece(1, base + 1_000 - 60_000, message(member.clone(), desc)), piece(2, base + 1_500 - 60_000, message(member.clone(), pivot))];
        let read = owner_messages(&behind, &[], 0, skew_of(Some(base + 3_000 - 60_000), base + 3_000));
        assert_eq!(read.iter().map(|m| m.at).collect::<Vec<_>>(), [base + 1_000 - 60_000, base + 1_500 - 60_000]);
        assert_eq!(plan(&read, &now(agents, base + 2_000)), None);
        // The turn's end handled 35s after its node wrote it (a late
        // reconnect): the owner's message at 0, the agent's registration at
        // +20s, the end mark at +40s, handled at +75s. Read as a clock
        // behind, the message would pass for +35s, newer than the agent's.
        let late = [piece(1, base - 60_000, message(member.clone(), desc)), piece(2, base, message(member.clone(), pivot))];
        let read = owner_messages(&late, &[], 0, skew_of(Some(base + 40_000), base + 75_000));
        assert_eq!(read.last().map(|m| m.at), Some(base));
        assert_eq!(plan(&read, &now(agents, base + 20_000)), None, "the agent's registration stands");
        let unclamped = owner_messages(&late, &[], 0, -35_000);
        assert!(plan(&unclamped, &now(agents, base + 20_000)).is_some(), "the hazard the clamp keeps out");
        // Read on the node's clock, ahead, the pivot would pass for newer.
        let ahead = [said(1, 61_000, desc), said(2, 61_500, pivot)];
        assert!(plan(&ahead, &now(agents, 2_000)).is_some());
    }
}
