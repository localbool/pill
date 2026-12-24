//! Who may keep, settle and read the notes the owner's assistant and the
//! conversations that share its hive mind keep for one another
//! (`r_assistant_note`, Assistant Hive Mind S1).
//!
//! - The member and the hub: every note.
//! - The owner's own thread (his assistant, its helpers outside projects,
//!   his routines' runs), not sealed in: every note but one about (or
//!   written by) a contact kept for a sealed project, which is not there.
//! - A contact's conversation, not sealed in, whose hive mind shares
//!   anything (never a read-only or blocked contact's):
//!   - `with_owner` notes kept with its own contact alone;
//!   - `trusted_circle` notes where its mode is the Trusted circle, never
//!     one written by or about a contact walled off from others (read
//!     only, blocked, kept private, or kept for a sealed project); it
//!     writes them only where it is not kept private itself;
//!   - never an `owner_only` note.
//! - A thread of work, a routine's run, a view or an outside caller: none.
//!
//! A note a caller may not read is refused in the very words of one that
//! is not there, and a contact it may not name is refused before it is
//! looked for: no answer says whether another contact or note is there.

use pill_proto::*;
use rusqlite::types::Value as Sql;
use rusqlite::Connection;

use crate::ctx::{self, not_allowed, R};

const WORK_KEEPS_NONE: &str = "shared assistant notes are the owner's assistant's and his contacts' conversations' alone: a thread of work keeps none";
const SEALED_OWNER: &str = "the owner's assistant thread is in a sealed compartment: it reaches nothing from there";
const SEALED_CONVERSATION: &str = "this conversation is in a sealed compartment: it reaches no shared assistant note from there";

/// Who is asking, as shared assistant notes tell callers apart.
pub(crate) enum Caller {
    /// The member or the hub: every note.
    Member,
    /// A thread of the owner's own, open: every note whose contacts it
    /// reaches.
    Owner { row: Box<Thread> },
    /// A contact's conversation (or its helper), open, with its contact as
    /// it is now and its hive-mind mode (never `off`).
    /// `circle`: the contacts of its live circle (`assistant::circle_of`),
    /// the only others a note it reads may be about or by.
    Contact { me: Box<Contact>, mode: AssistantHiveMindMode, row: Box<Thread>, line: Option<String>, circle: std::collections::HashSet<ContactId> },
}

impl Caller {
    /// The thread asking, if a thread asks.
    pub(crate) fn thread(&self) -> Option<&Thread> {
        match self {
            Caller::Member => None,
            Caller::Owner { row } | Caller::Contact { row, .. } => Some(row),
        }
    }

    /// Who it is, as a refusal names it.
    pub(crate) fn who(&self) -> String {
        match self {
            Caller::Contact { me, .. } => format!("{}'s assistant", me.name),
            _ => "the owner's assistant".to_owned(),
        }
    }
}

/// The caller, or why it may not touch shared assistant notes at all.
pub(crate) fn caller_of(conn: &Connection, actor: &Actor) -> R<Caller> {
    match actor {
        Actor::Member { .. } | Actor::Hub => Ok(Caller::Member),
        Actor::Thread { thread } => {
            let row: Thread = ctx::need(conn, thread.as_str())?;
            let whose = crate::reduce::assistant::Owners::of(conn)?.whose(&row)?;
            let (contact, line) = match &whose {
                _ if whose.owners() => {
                    if !crate::reduce::assistant::open_thread_on(conn, &row)? {
                        return not_allowed(SEALED_OWNER);
                    }
                    return Ok(Caller::Owner { row: Box::new(row) });
                }
                crate::reduce::assistant::Whose::Tagged(tag) => (tag.contact_id.clone(), Some(tag.line.clone())),
                crate::reduce::assistant::Whose::Contact { id, line } => (id.clone(), Some(line.clone())),
                _ => return not_allowed(WORK_KEEPS_NONE),
            };
            // Sealed in (a conversation a line's rule routed into a sealed
            // project): no note, whatever its tag says.
            if !crate::reduce::assistant::open_thread_on(conn, &row)? {
                return not_allowed(SEALED_CONVERSATION);
            }
            let me = ctx::get::<Contact>(conn, contact.as_str())?;
            let mode = me.as_ref().map_or(AssistantHiveMindMode::Off, Contact::hive_mind_mode);
            match me {
                // A contact kept for a sealed project: none, as its sealed
                // conversation keeps none (Review 1 M2).
                Some(me) if mode.shares() && !crate::reduce::assistant::open_contact_on(conn, &me)? => not_allowed(SEALED_CONVERSATION),
                // A group with a walled person is out of the circle both
                // ways (Review 2 P2-R2-2): it keeps and reads no shared
                // note, the owner's circle-wide ones included.
                Some(me) if mode.shares() && crate::reduce::assistant::group_walled(conn, &me)? => {
                    not_allowed(format!("{}'s assistant shares no hive mind: someone in the group is kept apart from it", me.name))
                }
                Some(me) if mode.shares() => {
                    let circle = crate::reduce::assistant::circle_of(conn, &me)?.into_iter().map(|c| c.id).collect();
                    Ok(Caller::Contact { me: Box::new(me), mode, row: Box::new(row), line, circle })
                }
                Some(me) => not_allowed(format!("{}'s assistant shares no hive mind: it keeps no shared notes", me.name)),
                None => not_allowed("this conversation's contact is gone: it keeps no shared notes"),
            }
        }
        Actor::Routine { .. } => not_allowed("a routine's run keeps shared assistant notes from its thread"),
        Actor::Page { .. } => not_allowed("a view keeps no shared assistant notes"),
        Actor::Outside { .. } => not_allowed(WORK_KEEPS_NONE),
    }
}

/// Whether a contact named on a note (as its subject or its writer) is one
/// `caller` may be told of: the member always; the owner's thread one it
/// reaches; a contact's conversation its own, the owner's, or one not
/// walled off from others and reached. A contact gone is told of to the
/// owner's side alone.
fn sees_contact(conn: &Connection, caller: &Caller, id: &ContactId) -> R<bool> {
    let found = ctx::get::<Contact>(conn, id.as_str())?;
    match caller {
        Caller::Member => Ok(true),
        Caller::Owner { .. } => match found {
            Some(c) => crate::reduce::assistant::open_contact_on(conn, &c),
            None => Ok(true),
        },
        Caller::Contact { me, circle, .. } => {
            if *id == me.id {
                return Ok(true);
            }
            // The owner's own contact is never walled off, but reached as
            // the wiki wall reaches it (`open_contact_on`, M2); any other
            // only while it is of the caller's live circle (Review 1 P1-2):
            // one walled off, its hive mind off or with the owner alone
            // since, is no one's to be told of.
            match found {
                Some(c) if c.tier() == Tier::Owner => crate::reduce::assistant::open_contact_on(conn, &c),
                Some(c) => Ok(circle.contains(&c.id)),
                None => Ok(false),
            }
        }
    }
}

/// [`sees_contact`], each contact named read once a list.
#[derive(Default)]
struct Seen(std::collections::HashMap<ContactId, bool>);

impl Seen {
    fn contact(&mut self, conn: &Connection, caller: &Caller, id: &ContactId) -> R<bool> {
        if let Some(sees) = self.0.get(id) {
            return Ok(*sees);
        }
        let sees = sees_contact(conn, caller, id)?;
        self.0.insert(id.clone(), sees);
        Ok(sees)
    }
}

/// Whether `caller` may read `note` (and so settle or supersede it).
pub(crate) fn may_read(conn: &Connection, caller: &Caller, note: &AssistantNoteRow) -> R<bool> {
    may_read_in(conn, caller, note, &mut Seen::default())
}

fn may_read_in(conn: &Connection, caller: &Caller, note: &AssistantNoteRow, seen: &mut Seen) -> R<bool> {
    if let Caller::Contact { me, mode, .. } = caller {
        let in_scope = match note.scope {
            AssistantNoteScope::OwnerOnly => false,
            AssistantNoteScope::WithOwner => note.contact_id.as_ref() == Some(&me.id),
            AssistantNoteScope::TrustedCircle => *mode == AssistantHiveMindMode::TrustedCircle,
        };
        if !in_scope {
            return Ok(false);
        }
    }
    for named in [note.contact_id.as_ref(), note.author_contact_id.as_ref()].into_iter().flatten() {
        if !seen.contact(conn, caller, named)? {
            return Ok(false);
        }
    }
    Ok(true)
}

/// Whether `caller`, which reads `note` ([`may_read`]), may also settle or
/// supersede it: the owner's side any it reads; a contact's conversation
/// only one it wrote, or a `with_owner` note kept with its own contact,
/// never the owner's or another contact's (their words are not its to
/// call done).
pub(crate) fn may_mutate(caller: &Caller, note: &AssistantNoteRow) -> bool {
    match caller {
        Caller::Member | Caller::Owner { .. } => true,
        Caller::Contact { me, .. } => {
            note.author_contact_id.as_ref() == Some(&me.id) || (note.scope == AssistantNoteScope::WithOwner && note.contact_id.as_ref() == Some(&me.id))
        }
    }
}

/// How many notes a list reads at a time.
const PAGE_FEWEST: usize = 64;

/// The notes `caller` may read, by `args` (left without a status, the
/// active ones), newest first, at most its limit (50; never more than
/// 500). Read newest first a page at a time, only until the limit is met:
/// what a contact's conversation could never read (an owner-only note, one
/// kept with another contact, a circle note where its mode is not the
/// circle) is left out in SQL, before anything of it is read.
pub(crate) fn list(conn: &Connection, caller: &Caller, args: &AssistantNoteListArgs) -> R<Vec<AssistantNoteRow>> {
    let mut cond = vec!["gone = 0".to_owned(), "status = ?".to_owned()];
    let mut params = vec![Sql::Text(args.status.unwrap_or_default().as_str().to_owned())];
    if let Some(scope) = args.scope {
        cond.push("scope = ?".into());
        params.push(Sql::Text(scope.as_str().to_owned()));
    }
    if let Caller::Contact { me, mode, .. } = caller {
        let circle = if *mode == AssistantHiveMindMode::TrustedCircle { "scope = 'trusted_circle' OR " } else { "" };
        cond.push(format!("({circle}(scope = 'with_owner' AND contact_id = ?))"));
        params.push(Sql::Text(me.id.to_string()));
    }
    if let Some(contact) = &args.contact_id {
        cond.push("(contact_id = ? OR json_extract(body, '$.author_contact_id') = ?)".into());
        params.extend([Sql::Text(contact.to_string()), Sql::Text(contact.to_string())]);
    }
    let limit = args.limit.unwrap_or(50).clamp(1, 500) as usize;
    let page = limit.max(PAGE_FEWEST);
    let sql = |after: bool| {
        let past = if after { " AND (at, id) < (?, ?)" } else { "" };
        format!("SELECT body FROM {} WHERE {}{past} ORDER BY at DESC, id DESC LIMIT {page}", crate::schema::table(RowKind::AssistantNote), cond.join(" AND "))
    };
    let mut seen = Seen::default();
    let mut out: Vec<AssistantNoteRow> = Vec::new();
    let mut last: Option<(Millis, String)> = None;
    loop {
        let mut params = params.clone();
        if let Some((at, id)) = &last {
            params.extend([Sql::Integer(*at), Sql::Text(id.clone())]);
        }
        let bodies: Vec<String> = {
            let mut stmt = conn.prepare_cached(&sql(last.is_some()))?;
            let rows = stmt.query_map(rusqlite::params_from_iter(params.iter()), |row| row.get(0))?;
            rows.collect::<rusqlite::Result<_>>()?
        };
        let more = bodies.len() == page;
        for body in bodies {
            let note: AssistantNoteRow = serde_json::from_str(&body)?;
            last = Some((note.at, note.id.to_string()));
            if may_read_in(conn, caller, &note, &mut seen)? {
                out.push(note);
                if out.len() == limit {
                    return Ok(out);
                }
            }
        }
        if !more {
            return Ok(out);
        }
    }
}
