//! What an approval's `action` says of a held DocuSign, Xero or Bigcapital
//! call: each operation is what it does ([`VERBS`]) to what it acts on
//! ([`THINGS`]), and an action begins with a verb of its own, then names the
//! thing. A verb no row gives an operation begins no approval of it: `Set
//! invoice inv-9 to draft` sends nothing, and `Confirm the payment bounced`
//! pays nothing.
//!
//! What follows is held to it too: a denial, an opposite (`Approve the hold on
//! the invoice`), a word of how the thing stands (`Invoice Acme is on hold`)
//! or a draft left one fits nothing. The `target` is held to the same, whatever
//! the action says. A company's own name (`No Frills Ltd`, `Reverse Logistics
//! Ltd`) says none of that ([`unnamed`]).

use super::{folded, hosted, name_words, singular, tokens, xero_records};

const AUTHORISE: &[&str] = &["authorise", "authorize", "approve", "issue", "finalise", "finalize"];
const CREATE: &[&str] = &["create", "make", "issue", "raise", "add", "enter", "record", "approve", "authorise", "authorize"];
const EDIT: &[&str] = &["update", "change", "edit", "amend", "correct", "modify", "adjust", "revise"];
const OFF: &[&str] = &["void", "cancel", "delete", "remove", "revoke"];
const ARCHIVE: &[&str] = &["archive", "deactivate", "void", "cancel", "delete", "remove", "revoke"];

/// What a tool does, by the verb its name begins with, and the verbs an
/// approval says it with. `confirm` is in none: it may only say that a thing
/// is so. Nor is `set`, which leaves it to what follows. A tool whose verb is
/// not here is said with that verb alone.
const VERBS: [(&str, &[&str], &[&str]); 15] = [
    ("create", &["create", "put"], CREATE),
    ("update", &["update", "edit", "change", "amend", "patch", "correct"], EDIT),
    ("authorise", &["authorise", "authorize", "approve", "finalise", "finalize"], AUTHORISE),
    ("submit", &["submit"], &["submit"]),
    ("post", &["post", "publish"], &["post", "publish"]),
    ("send", &["send", "email"], &["send", "email"]),
    ("accept", &["accept"], &["accept"]),
    ("decline", &["decline"], &["decline", "reject"]),
    ("settle", &["pay", "settle"], &["pay", "settle"]),
    ("void", &["void", "cancel", "delete", "remove", "revoke"], OFF),
    ("archive", &["archive", "deactivate"], ARCHIVE),
    ("start", &["trigger", "start", "launch", "run"], &["start", "trigger", "launch", "run", "begin"]),
    ("complete", &["complete", "finish"], &["complete", "finish"]),
    ("generate", &["generate"], &["generate", "create", "make"]),
    ("add", &["add"], &["add", "create"]),
];

/// What a call acts on, by the words that name it, and the verbs that say both
/// at once where the call makes one or lets it go (`Invoice Acme`, `Pay
/// Northwind`). Of two words, the second is in the table by itself or not at
/// all: a plain `order` is a customer's, and names nothing here.
const THINGS: [(&str, &[&str], &[&str]); 17] = [
    ("transfer", &["bank transfer", "transfer"], &["transfer", "move"]),
    ("transaction", &["bank transaction", "transaction", "deposit"], &[]),
    ("credit note", &["credit note", "credit"], &["credit"]),
    ("purchase order", &["purchase order"], &[]),
    ("invoice", &["invoice"], &["invoice"]),
    ("bill", &["bill"], &["bill"]),
    ("payment", &["payment", "prepayment", "overpayment"], &["pay", "settle"]),
    ("quote", &["quote", "quotation"], &["quote"]),
    ("journal", &["journal"], &["journal"]),
    ("refund", &["refund", "chargeback"], &[]),
    ("payout", &["payout"], &[]),
    ("subscription", &["subscription"], &[]),
    ("dispute", &["dispute"], &[]),
    ("envelope", &["envelope"], &[]),
    ("recipient", &["recipient", "signer"], &[]),
    ("reminder", &["reminder"], &[]),
    ("signature", &["signature"], &[]),
];

/// The statuses a Xero call may give a record, and what giving one does.
/// `DRAFT` gives none, nor does a contact's `ACTIVE`, and any other is said by
/// no approval.
const STATUSES: [(&str, &str); 8] =
    [("SUBMITTED", "submit"), ("AUTHORISED", "authorise"), ("AUTHORIZED", "authorise"), ("POSTED", "post"), ("SENT", "send"), ("ACCEPTED", "accept"), ("DECLINED", "decline"), ("PAID", "settle")];
/// The things that are papers: an envelope may be of one.
const PAPERS: [&str; 7] = ["invoice", "bill", "quote", "purchase order", "credit note", "envelope", "signature"];

/// What a verb that needs no thing after it may be said of, beside its own.
fn takes(verb: &str, thing: &str) -> bool {
    match verb {
        "pay" | "settle" => ["invoice", "bill", "payment", "subscription", "purchase order", "quote", "transaction"].contains(&thing),
        "transfer" | "move" => ["payment", "transaction"].contains(&thing),
        "credit" => ["invoice", "bill", "subscription", "purchase order"].contains(&thing),
        "journal" => ["invoice", "bill", "payment", "transaction", "credit note", "subscription"].contains(&thing),
        "invoice" | "bill" | "quote" => ["subscription", "purchase order"].contains(&thing),
        "void" => PAPERS.contains(&thing),
        _ => true,
    }
}

/// What an approval's `action` says for one held operation.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Says {
    /// The verbs it begins with, before the thing.
    verbs: Vec<String>,
    /// The verbs that say the thing themselves.
    alone: Vec<&'static str>,
    /// What it acts on, by [`THINGS`]; none: anything but a reminder or a
    /// recipient (`Send the NDA`).
    things: Vec<&'static str>,
    /// For a tool that acts on none of them: the words of its name, one of
    /// which is said (`contact`, `workflow`).
    nouns: Vec<String>,
    /// Whether it calls something off.
    off: bool,
    /// Whether the thing's name may begin it (`Payment for invoice 12`).
    noun_first: bool,
    /// Whether the tool's own name says what it does: never where the call's
    /// status or a flag does.
    by_name: bool,
    /// Whether what it writes could have stayed a draft, and does not.
    drafts: bool,
    /// Whose debt its invoice or bill is, where the call says.
    owed: Option<Owed>,
}

/// Which way an invoice's money goes: `Bill Acme` is what Acme owes, and `Bill
/// from Acme` what is owed to it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Owed {
    ToUs,
    ByUs,
}

/// What a tool's own verb does, by [`VERBS`].
fn does_of(verb: &str) -> Option<&'static str> {
    VERBS.iter().find(|(_, own, _)| own.contains(&verb)).map(|(does, ..)| *does)
}

/// Whether doing it calls something off.
fn undoes(does: &str) -> bool {
    does == "void" || does == "archive"
}

/// The verbs that say it.
fn said_with(does: &str) -> &'static [&'static str] {
    VERBS.iter().find(|(of, ..)| *of == does).map_or(&[], |(_, _, verbs)| *verbs)
}

/// The verbs that say a thing is made, all by themselves.
fn alone_of(thing: &str) -> &'static [&'static str] {
    THINGS.iter().find(|(of, ..)| *of == thing).map_or(&[], |(_, _, alone)| *alone)
}

fn owned(verbs: &[&str]) -> Vec<String> {
    verbs.iter().map(|v| (*v).to_owned()).collect()
}

impl Says {
    /// `does` to one of `things`.
    fn of(does: &str, things: &[&'static str]) -> Says {
        let makes = ["create", "authorise", "post"].contains(&does);
        Says {
            verbs: owned(said_with(does)),
            alone: if makes { things.iter().flat_map(|thing| alone_of(thing)).copied().collect() } else { Vec::new() },
            things: things.to_vec(),
            off: undoes(does),
            noun_first: does == "create" || does == "post",
            by_name: true,
            ..Says::default()
        }
    }

    /// A tool that acts on nothing the table has: its own verb, and a word of
    /// its name.
    pub(super) fn tool(tool: &str) -> Says {
        let own = name_words(tool).first().cloned().unwrap_or_default();
        let does = does_of(&own);
        let mut verbs = does.map_or_else(|| if own.is_empty() || own == "confirm" { Vec::new() } else { vec![own.clone()] }, |does| owned(said_with(does)));
        // Making a contact goes live nowhere, so none of that is said of it.
        if does == Some("create") {
            verbs = owned(&["create", "add", "make"]);
        }
        Says { verbs, nouns: nouns_of(tool), off: does.is_some_and(undoes), by_name: true, ..Says::default() }
    }

    /// An envelope sent for signing.
    pub(super) fn envelope_sent(by_name: bool) -> Says {
        Says { verbs: owned(&["send", "sign"]), by_name, ..Says::default() }
    }

    /// An envelope called off. `Void the NDA` says it all; `Remove` and the
    /// like are said of the envelope alone, never of what is in it.
    pub(super) fn envelope_voided(by_name: bool) -> Says {
        Says { verbs: owned(OFF), alone: vec!["void"], things: vec!["envelope"], off: true, by_name, ..Says::default() }
    }

    /// Its signers reminded.
    pub(super) fn reminder() -> Says {
        Says { verbs: owned(&["send"]), alone: vec!["remind", "nudge", "resend"], things: vec!["reminder"], by_name: true, ..Says::default() }
    }

    /// Its recipients changed.
    pub(super) fn recipients() -> Says {
        Says { verbs: owned(&["change", "add", "update", "correct", "replace", "edit", "amend", "modify", "reassign"]), things: vec!["recipient", "envelope"], by_name: true, ..Says::default() }
    }

    /// A Xero write, by its tool's name and the statuses and types its call
    /// gives the records it writes (`contacts`: those by a contact's own key).
    /// An update that puts a record live is said as that, and one that puts a
    /// contact away as archiving it, never as an edit. `Err`: why no approval
    /// can say it.
    pub(super) fn xero(tool: &str, off: bool, statuses: &[String], contacts: &[String], types: &[String]) -> Result<Says, String> {
        let name = folded(tool);
        let does = does_of(&name_words(tool).first().cloned().unwrap_or_default());
        let of_contacts = matches!(xero_records(tool).as_slice(), [record] if record.is("contact"));
        if let Some(status) = contacts.iter().find(|status| !["ACTIVE", "ARCHIVED"].contains(&status.as_str())) {
            return Err(format!("it gives a contact the status `{status}`, which Pill has no words for: leave it out, or make that change in Xero itself"));
        }
        let mut gives: Vec<&str> = Vec::new();
        for status in statuses.iter().chain(contacts).map(String::as_str).filter(|s| *s != "DRAFT") {
            let gave = match status {
                "VOIDED" | "DELETED" => "void",
                "ARCHIVED" if of_contacts => "archive",
                "ACTIVE" if of_contacts => "keep",
                _ => STATUSES.iter().find(|(of, _)| *of == status).map(|(_, does)| *does).ok_or_else(|| format!("it gives the status `{status}`, which Pill has no words for: leave the status out, or make that change in Xero itself"))?,
            };
            if !gives.contains(&gave) {
                gives.push(gave);
            }
        }
        if gives.len() > 1 || (off && gives.iter().any(|gave| !undoes(gave))) {
            return Err("it gives its records more than one status, and no one approval says them all: make one call per status".into());
        }
        let archives = gives.first() == Some(&"archive");
        let gives = gives.first().copied().filter(|gave| !undoes(gave) && *gave != "keep");
        match (does, gives) {
            _ if off => {}
            (_, None) | (Some("update"), _) => {}
            (Some("create"), Some(gave)) if gave != "decline" => {}
            (Some(does), Some(gave)) if does == gave => {}
            _ => return Err("it gives a status that is not what its tool does, so no approval can say which it does: leave the status out, or give it with an update".into()),
        }
        let owed = match (types.iter().any(|t| t == "ACCREC"), types.iter().any(|t| t == "ACCPAY")) {
            (true, true) => return Err("it writes both what is owed (`ACCPAY`) and what is due (`ACCREC`): make one call per `Type`".into()),
            (true, false) => Some(Owed::ToUs),
            (false, true) => Some(Owed::ByUs),
            _ => None,
        };
        let things: &[&'static str] = match () {
            () if name.contains("creditnote") => &["credit note"],
            // A bill is an invoice there, told by its `Type`.
            () if name.contains("invoice") => match owed {
                Some(Owed::ToUs) => &["invoice"],
                Some(Owed::ByUs) => &["bill"],
                None => &["invoice", "bill"],
            },
            () if name.contains("manualjournal") => &["journal"],
            () if name.contains("banktransfer") => &["transfer"],
            () if name.contains("banktransaction") => &["transaction"],
            () if name.contains("payment") => &["payment"],
            () if name.contains("quote") => &["quote"],
            () if name.contains("purchaseorder") => &["purchase order"],
            () => {
                let says = Says::tool(tool);
                return Ok(match gives.filter(|_| does == Some("update")) {
                    _ if archives && !says.off => Says { verbs: owned(ARCHIVE), off, by_name: false, ..says },
                    // Called off by the status its call gives, whatever its name.
                    _ if off && !says.off => Says { verbs: owned(OFF), off, by_name: false, ..says },
                    Some(gave) => Says { verbs: owned(said_with(gave)), by_name: false, ..says },
                    None => says,
                });
            }
        };
        if off {
            let named = does.filter(|does| undoes(does));
            return Ok(Says { by_name: named.is_some(), ..Says::of(named.unwrap_or("void"), things) });
        }
        let mut says = match (does, gives) {
            (Some("update"), Some(gave)) => Says { by_name: false, ..Says::of(gave, things) },
            (Some(does), _) => Says::of(does, things),
            (None, _) => Says { verbs: Says::tool(tool).verbs, ..Says::of("", things) },
        };
        if does == Some("create") {
            // Made and put live at once is said either way.
            let journal = if things == ["journal"] { Some("post") } else { None };
            says.verbs.extend(gives.into_iter().chain(journal).flat_map(|does| owned(said_with(does))));
        }
        let drafts = things != ["payment"] && things != ["transfer"];
        Ok(Says { drafts, ..says }.owed(owed))
    }

    /// A Bigcapital command that posts: a flag says so, so its name does not.
    pub(super) fn bigcapital(resource: &str, action: &str) -> Says {
        let (does, thing, more, owed): (&str, &'static str, &[&str], Option<Owed>) = match (resource, action) {
            ("journals", "publish") => ("post", "journal", &[], None),
            ("journals", _) => ("create", "journal", &["post", "publish"], None),
            ("bills", _) => ("create", "bill", &["open"], Some(Owed::ByUs)),
            _ => ("create", "invoice", &["deliver", "send"], Some(Owed::ToUs)),
        };
        let mut says = Says { by_name: false, drafts: true, ..Says::of(does, &[thing]) }.owed(owed);
        says.verbs.extend(owned(more));
        says
    }

    /// Of a debt that goes one way: `Invoice Acme` and `Bill Acme` say only
    /// that Acme owes it.
    fn owed(mut self, owed: Option<Owed>) -> Says {
        match owed {
            Some(Owed::ToUs) if !self.alone.is_empty() => self.alone = vec!["invoice", "bill"],
            Some(Owed::ByUs) => self.alone.clear(),
            _ => {}
        }
        Says { owed, ..self }
    }

    /// The verb of its own a word is, as one that says what to do (`send`,
    /// `sends`, `sending`): `sent` and `voided` say how a thing is.
    fn begins(&self, word: &str) -> Option<&str> {
        self.verbs.iter().map(String::as_str).chain(self.alone.iter().copied()).find(|verb| does(word, verb))
    }

    /// How an `action` says it, for a refusal.
    pub(super) fn ways(&self, op: &str) -> String {
        let mut verbs: Vec<&str> = Vec::new();
        for verb in self.alone.iter().copied().chain(self.verbs.iter().map(String::as_str)) {
            if !verbs.contains(&verb) && !["authorize", "finalize"].contains(&verb) {
                verbs.push(verb);
            }
        }
        let or = |all: &[&str]| all.iter().map(|w| format!("`{w}`")).collect::<Vec<_>>().join(" or ");
        if verbs.is_empty() {
            return format!("`Run {op}`");
        }
        let nouns: Vec<&str> = if self.nouns.is_empty() { self.things.clone() } else { self.nouns.iter().map(String::as_str).collect() };
        let then = if nouns.is_empty() { String::new() } else { format!(", naming the {}", or(&nouns)) };
        format!("{}{then}", or(&verbs))
    }

    /// Whether it is done to an envelope, whose papers may be anything.
    fn signs(&self) -> bool {
        (self.things.is_empty() && self.nouns.is_empty()) || ["envelope", "reminder"].iter().any(|thing| self.things.contains(thing))
    }

    /// Whether a thing is what this is done to.
    fn own(&self, thing: &str) -> bool {
        self.things.contains(&thing) || self.nouns.iter().any(|noun| noun == thing) || (thing == "envelope" && self.signs())
    }

    /// Whether a `target` may name a thing: its own, or one it is of (a
    /// payment's invoice).
    fn goes_with(&self, thing: &str) -> bool {
        if self.own(thing) {
            return true;
        }
        if self.signs() {
            // `Send the refund policy for signature` sends no refund.
            return !["reminder", "recipient"].contains(&thing) || self.things.contains(&"reminder");
        }
        if self.off {
            return false;
        }
        match self.things.first().copied() {
            None => thing == "envelope",
            Some("payment") => takes("pay", thing),
            Some("transfer") => takes("transfer", thing),
            Some("transaction") => ["invoice", "bill", "payment", "transfer"].contains(&thing),
            Some("credit note") => takes("credit", thing),
            Some("journal") => takes("journal", thing) || ["transfer", "payout"].contains(&thing),
            Some("invoice" | "bill") => ["quote", "purchase order", "subscription"].contains(&thing),
            Some("purchase order") => thing == "quote",
            _ => false,
        }
    }

    /// Whether the thing at `at`, `len` words long, only says which of the
    /// tool's own it is (`the refund workflow`).
    fn compound(&self, words: &[String], at: usize, len: usize) -> bool {
        words.get(at + len).is_some_and(|next| self.nouns.contains(&singular(next)))
    }

    /// Whether any word speaks of a refund, wherever it stands.
    fn refunds(&self, words: &[String]) -> bool {
        !self.signs() && !self.own("refund") && (0..words.len()).any(|at| hosted::form_of(&words[at], "refund") && !self.compound(words, at, 1) || thing_at(words, at).is_some_and(|(thing, len)| thing == "refund" && !self.compound(words, at, len)))
    }

    /// Whether any words speak of writing a thing off, wherever they stand, and
    /// this neither calls one off nor has it in its name. A journal or a credit
    /// note is how the books write one off (`the write-off journal`, `the credit
    /// note to write off invoice 12`): there, only what writes off that very
    /// journal or note counts ([`Says::writes_itself_off`]).
    fn writes_off(&self, op: &str, said: &str) -> bool {
        let (words, gaps) = (&tokens(said)[..], &gaps(said)[..]);
        let off = |words: &[String], at: usize| {
            let writes = hosted::form_of(&words[at], "write") || ["wrote", "written"].contains(&words[at].as_str());
            if ["writeoff", "writeoffs"].contains(&words[at].as_str()) { Some(at) } else { (at + 1..words.len()).take_while(|n| writes && !STOPS.contains(&words[*n].as_str())).find(|n| ["off", "offs"].contains(&words[*n].as_str())) }
        };
        let name = name_words(op);
        let books = self.own("journal") || self.own("credit note");
        let counts = |at: usize| off(words, at).is_some_and(|end| !self.compound(words, end, 1) && (!books || self.writes_itself_off(words, gaps, at, end)));
        !self.off && !self.signs() && !(0..name.len()).any(|at| off(&name, at).is_some()) && (0..words.len()).any(counts)
    }

    /// Whether the write-off said from `at` to `end` is of the operation's own
    /// thing: named between (`writing the credit note off`, `write it off`),
    /// after (`writing off credit note cn-1`, `the write-off of the journal`) or
    /// just before (`the credit note write-off`, `credit note cn-1, to be
    /// written off`). `The write-off journal` is what writes another off. One
    /// that is there already is taken to be what is written off (`credit note
    /// cn-1 for Acme write-off`), but where the words say it is what writes off,
    /// or name another thing that is ([`Says::writes_another_off`]).
    fn writes_itself_off(&self, words: &[String], gaps: &[Gap], at: usize, end: usize) -> bool {
        const IT: [&str; 10] = ["it", "its", "them", "this", "that", "these", "those", "both", "all", "everything"];
        const SOON: [&str; 7] = ["now", "today", "please", "entirely", "completely", "fully", "again"];
        // What may stand between a thing and that it is written off, and what of the thing is.
        const LINKS: [&str; 13] = ["to", "be", "been", "being", "as", "is", "are", "was", "were", "now", "and", "then", "or"];
        const PARTS: [&str; 8] = ["s", "balance", "full", "total", "partial", "entire", "complete", "final"];
        let is = |n: usize, own: bool| thing_at(words, n).is_some_and(|(thing, _)| self.own(thing) == own);
        let word = |n: usize| words[n].as_str();
        if (at + 1..end).any(|n| is(n, true) || IT.contains(&word(n))) || words.get(end + 1).is_some_and(|next| ["it", "its", "them"].contains(&next.as_str())) {
            return true;
        }
        // `Write` may be the noun's; any other form, or one after `to`, is the verb's.
        let written = word(at) == "written";
        let verb = ["writing", "writes", "wrote", "written"].contains(&word(at)) || (word(at) == "write" && gaps[at] == Gap::Break && gaps[end] == Gap::Space) || (word(at) == "write" && at.checked_sub(1).is_some_and(|n| ["to", "and", "or", "then", "please", "we", "i", "will"].contains(&word(n))));
        let next = (end + 1..words.len()).find(|n| word(*n) != "of" && !ARTICLES.contains(&word(*n))).unwrap_or(words.len());
        if (verb || next > end + 1) && (next..words.len()).take_while(|n| !STOPS.contains(&word(*n))).any(|n| is(n, true)) {
            return true;
        }
        // One that is made has nothing yet to write off, so `for write-off` is why.
        let makes = self.verbs.iter().any(|verb| verb == "create");
        let bare = words.get(end + 1).is_none_or(|next| STOPS.contains(&next.as_str()) || SOON.contains(&next.as_str()));
        let mut from = at;
        while from > 0 && (bare || written) && (LINKS.contains(&word(from - 1)) || (!makes && word(from - 1) == "for")) {
            from -= 1;
        }
        let linked = from;
        while from > 0 && PARTS.contains(&word(from - 1)) {
            from -= 1;
        }
        if self.just_named(words, from) {
            return true;
        }
        !makes && !self.writes_another_off(words, gaps, (linked, at, end), verb)
    }

    /// Whether the write-off said from `at` to `end` is one by the operation's
    /// own thing (`the write-off journal`), or of another that is named with it:
    /// after (`to write off invoice inv-9`, `a write-off for the Acme debt`) or
    /// before (`the bad-debt write-off`, `for invoice inv-9, written off`, whose
    /// link to it begins at `linked`). What stands past a mark is said apart: `a
    /// write-off: credit note cn-1`.
    fn writes_another_off(&self, words: &[String], gaps: &[Gap], (linked, at, end): (usize, usize, usize), verb: bool) -> bool {
        let word = |n: usize| words[n].as_str();
        let own = |n: usize| thing_at(words, n).is_some_and(|(thing, _)| self.own(thing));
        // What the books write off that is no record of theirs.
        const ASSETS: [&str; 8] = ["debt", "receivable", "inventory", "inventories", "stock", "asset", "equipment", "loan"];
        let another = |n: usize| ASSETS.contains(&singular(word(n)).as_str()) || ASSETS.contains(&word(n)) || thing_at(words, n).is_some_and(|(thing, _)| !self.own(thing));
        let joined = |n: &usize| gaps[*n] != Gap::Break;
        let first = (end + 1..words.len()).take_while(joined).find(|n| !ARTICLES.contains(&word(*n)) && !["of", "for", "against", "on"].contains(&word(*n)));
        let after: Vec<usize> = first.map(|first| (first..words.len()).take_while(joined).take_while(|n| !STOPS.contains(&word(*n))).collect()).unwrap_or_default();
        if after.iter().any(|n| own(*n)) {
            return !verb && first == Some(end + 1);
        }
        // `The stock of credit note cn-1` is that note's own.
        let past = after.last().map_or(words.len(), |last| last + 1);
        let of_own = words.get(past).is_some_and(|next| next == "of") && (past..words.len()).take_while(joined).skip(1).take_while(|n| !STOPS.contains(&word(*n))).any(own);
        if after.iter().any(|n| another(*n)) {
            return !of_own;
        }
        // Only what is said to be `written off` may stand past a mark from it.
        if word(at) != "written" && !(linked..=at).all(|n| joined(&n)) {
            return false;
        }
        let before = (0..linked).rev().take_while(|n| *n + 1 == linked || joined(&(n + 1))).take_while(|n| !STOPS.contains(&word(*n)));
        before.into_iter().find(|n| own(*n) || another(*n)).is_some_and(|n| !own(n))
    }

    /// The first word past `from`, where what it is done to begins, that turns
    /// it round: `Approve the hold on the invoice`, `Invoice voided`. A word for
    /// what some thing is like ([`described`]) turns nothing round, but for the
    /// thing itself that is done (`Pay the bounced payment`, `Send the voided
    /// NDA`), unless this calls it off.
    fn turned_round<'w>(&self, words: &'w [String], from: usize) -> Option<&'w str> {
        // What it is done to goes on past `and`, and past a word that names none yet.
        let head = (from..words.len()).find(|at| STOPS.contains(&words[*at].as_str()) && !["and", "or", "of", "but"].contains(&words[*at].as_str())).filter(|head| *head > from).unwrap_or(words.len());
        let itself = |at: usize| {
            (at + 1..words.len()).take_while(|n| !STOPS.contains(&words[*n].as_str())).any(|n| {
                self.nouns.contains(&singular(&words[n])) || thing_at(words, n).is_some_and(|(thing, _)| self.own(thing) || (self.things == ["payment"] && ["invoice", "bill"].contains(&thing)))
            })
        };
        // Only a contact is archived, so elsewhere the word is of what a thing is for (`archive storage`).
        let archives = |at: usize| !self.off && self.nouns.iter().any(|noun| noun == "contact") && (["archive", "deactivate"].iter().any(|verb| hosted::form_of(&words[at], verb)) || ["archival", "deactivation"].contains(&words[at].as_str()));
        (1..words.len()).find(|at| (opposes(words, *at) || archives(*at)) && !(described(words, *at) && (self.off || (*at > head && !itself(*at))))).map(|at| words[at].as_str())
    }

    /// Whether an approval's `action` says this operation, and no other. The
    /// `target` may name the thing where the action leaves it out (`Authorise`,
    /// of `Invoice 12`), never what is done, and nothing against it whatever the
    /// action says. `facts`: the approval's, for a name the action gives.
    pub(super) fn fits(&self, op: &str, action: &str, target: &str, facts: &[&str]) -> Result<(), String> {
        let shown: Vec<&str> = std::iter::once(target).chain(facts.iter().copied()).collect();
        let (action, target) = (unnamed(action, false, &shown), unnamed(target, true, &[]));
        for (field, said) in [("action", &action), ("target", &target)] {
            if hosted::denies(said) {
                return Err(format!("its `{field}` says what is not to happen: say what `{op}` does, and put a name that reads as a denial in `facts` by itself, or write it in full between commas (`inv-9, No Frills Ltd`) in `target` too"));
            }
        }
        let (words, about) = (tokens(&action), tokens(&target));
        let undoes = name_words(op).iter().any(|w| reverses(w));
        if !undoes && words.iter().chain(&about).any(|w| reverses(w)) {
            return Err(format!("it speaks of a reversal, and `{op}` makes none: leave that out of its `action` and `target`, and put a name that has such a word in `facts` by itself"));
        }
        if [&action, &target].iter().any(|said| self.writes_off(op, said)) {
            return Err(format!("it speaks of writing something off, which is no part of `{op}`: say only what it does, and put why in `facts`"));
        }
        if self.stays_draft(&words, &about) {
            return Err(format!("it speaks of a draft, and what `{op}` does here leaves none: say what it does"));
        }
        let against = |field: &str, word: &str| {
            format!("its `{field}` says `{word}`, which may mean holding, stopping or taking back what `{op}` does: begin its `action` with {} and say no more, and put a name that has such a word in `facts` by itself, or write it in full between commas (`inv-9, Acme Holding Ltd`) in `target` too", self.ways(op))
        };
        let turned = |words: &[String], from: usize| self.turned_round(words, from).map_or(Ok(()), |word| Err(against("action", word)));
        let statement = |word: &str| format!("its `action` says how something stands (`{word}`), not what to do: begin it with {}", self.ways(op));
        let other = |thing: &str| format!("it approves something done to {}, not `{op}`: begin its `action` with {}, and put a name that has such a word (`Global Payments Inc`) in `facts` by itself, not in the `action`", a(thing), self.ways(op));

        // The target is held to all of it whatever the action says. What it
        // takes back may be said of it there (`Envelope env-1, to be voided`).
        let past: Vec<String> = std::iter::once(String::new()).chain(about.iter().filter(|w| !(self.off && w.ends_with("ed") && self.verbs.iter().any(|verb| hosted::form_of(w, verb)))).cloned()).collect();
        if let Some(word) = self.turned_round(&past, 1) {
            return Err(against("target", word));
        }
        let subject = object(&about, 0, true);
        if let Some((_, at, len)) = subject.filter(|(thing, at, len)| !self.goes_with(thing) && !self.compound(&about, *at, *len)) {
            return Err(format!("its `target` is {}, which `{op}` does nothing to: name there what it is done to, and put a name that has such a word (`Acme Credit Union`) in `facts`", a(&singular(&about[at..at + len].join(" ")))));
        }
        if self.refunds(&about) {
            return Err(format!("its `target` speaks of a refund, which `{op}` does not make: name there what it is done to, and put a name that has such a word in `facts`"));
        }

        if let Some((rest, at)) = self.named(op, &action) {
            if let Some(word) = stands(self, &action, &rest, at + 1, Some(at)) {
                return Err(statement(word));
            }
            if let Some((thing, ..)) = object(&rest, at + 1, true).filter(|(thing, at, len)| !(self.own(thing) || self.signs() && self.goes_with(thing) || self.compound(&rest, *at, *len))) {
                return Err(other(thing));
            }
            if self.refunds(&rest) {
                return Err(other("refund"));
            }
            return turned(&rest, at + 1);
        }
        let begin = || format!("its `action` does not begin with what `{op}` does: begin it with {}", self.ways(op));
        let first = words.first().map(String::as_str).unwrap_or_default();
        // `Sign and send the NDA`, `Review and approve the invoice`: two of its
        // own verbs, or one after getting it ready.
        let joined = words.get(1).is_some_and(|w| w == "and");
        // `Bill from Northwind` is what Northwind is owed, and no verb.
        let supplied = !joined && ["invoice", "bill"].contains(&singular(first).as_str()) && words.get(1).is_some_and(|w| w == "from");
        let (verb, start) = if joined {
            let ready = !self.off && ["create", "prepare", "review", "check"].iter().any(|verb| does(first, verb));
            let second = words.get(2).and_then(|w| self.begins(w)).filter(|_| ready || self.begins(first).is_some());
            (Some(second.ok_or_else(begin)?), 3)
        } else {
            (self.begins(first).filter(|_| !supplied), 1)
        };
        // The thing first, and no verb: `Bank transfer to savings`.
        let leads = match self.owed {
            Some(Owed::ToUs) => !supplied,
            Some(Owed::ByUs) => supplied,
            None => true,
        };
        let noun = verb.is_none() && leads && (self.noun_first || (supplied && !self.alone.is_empty())) && thing_at(&words, 0).is_some_and(|(thing, _)| self.things.contains(&thing));
        let start = if noun { 0 } else { start };
        if verb.is_none() && !noun {
            return Err(begin());
        }
        // `Record that payment cleared`, but `Authorise that invoice`.
        if words.get(start).is_some_and(|w| w == "that") {
            let next = words.get(start + 1).map(String::as_str).unwrap_or_default();
            let names = thing_at(&words, start + 1).is_some() || self.nouns.contains(&singular(next)) || (self.signs() && !ARTICLES.contains(&next));
            if !names {
                return Err(statement("that"));
            }
        }
        let named = (start..words.len()).find(|at| thing_at(&words, *at).is_some());
        if let Some(word) = stands(self, &action, &words, start, named) {
            return Err(statement(word));
        }
        turned(&words, start)?;
        if self.refunds(&words) {
            return Err(other("refund"));
        }
        let unsaid = || format!("it does not name what `{op}` acts on: begin its `action` with {}", self.ways(op));
        let part = |what: &str| format!("its `action` is of a part of {}, not of all of it, which is what `{op}` acts on: begin it with {}", a(what), self.ways(op));
        let said = object(&words, start, !self.off);
        // What the action is done to, where it names that; else the target does.
        let elsewhere = has_object(&action, start, self.off.then_some(target.as_str()));
        if !self.nouns.is_empty() {
            if let Some((thing, ..)) = said.filter(|(thing, at, len)| !self.own(thing) && !self.compound(&words, *at, *len)) {
                return Err(other(thing));
            }
            let is = |word: &String| self.nouns.contains(&singular(word));
            // An edit may be of a part of it (`Update the address of the contact`).
            let edits = self.verbs.iter().any(|verb| verb == "update");
            let ends = |word: &str| STOPS.contains(&word) && !(word == "of" && !self.off) && !(edits && ["for", "on", "in"].contains(&word));
            let stop = (start..words.len()).find(|at| ends(&words[*at])).unwrap_or(words.len());
            return match (start..stop).rev().find(|at| is(&words[*at])) {
                Some(at) if self.off && trails(&action, at, 1, &target) => Err(part(&words[at])),
                Some(_) => Ok(()),
                None if !elsewhere && about.iter().any(is) => Ok(()),
                None => Err(unsaid()),
            };
        }
        if let Some(verb) = verb.filter(|verb| self.alone.contains(verb)) {
            return match said {
                Some((thing, ..)) if !self.own(thing) && !takes(verb, thing) => Err(other(thing)),
                _ => Ok(()),
            };
        }
        if self.things.is_empty() {
            return match said {
                Some((thing @ ("reminder" | "recipient"), ..)) => Err(other(thing)),
                _ => Ok(()),
            };
        }
        match said {
            Some((thing, at, len)) if self.things.contains(&thing) => {
                if self.off && trails(&action, at, len, &target) {
                    return Err(part(thing));
                }
                Ok(())
            }
            Some((thing, ..)) => Err(other(thing)),
            // A person is added to an envelope the target names.
            None if elsewhere && !self.things.contains(&"recipient") => Err(unsaid()),
            None => match subject {
                Some((thing, ..)) if self.things.contains(&thing) => Ok(()),
                _ => Err(unsaid()),
            },
        }
    }

    /// An action that names the tool itself, first or after `Run`: its words
    /// with the name as one, and where that one is.
    fn named(&self, op: &str, action: &str) -> Option<(Vec<String>, usize)> {
        let tool = folded(op);
        if !self.by_name || tool.is_empty() {
            return None;
        }
        let parts: Vec<&str> = action.split_whitespace().collect();
        let is = |at: usize| parts.get(at).is_some_and(|part| folded(part) == tool);
        let runs = parts.first().is_some_and(|w| ["run", "use"].contains(&folded(w).as_str()));
        let at = if is(0) { 0 } else { Some(1).filter(|at| runs && is(*at))? };
        let mut words = tokens(&parts[..at].join(" "));
        words.push("tool".into());
        words.extend(tokens(&parts[at + 1..].join(" ")));
        Some((words, at))
    }

    /// Whether the operation's own thing is named straight before `at`, but for
    /// its number or its amount (`payment pay-9`, `the payment of USD 49`).
    fn just_named(&self, words: &[String], at: usize) -> bool {
        let digits = |n: usize| words[n].contains(|c: char| c.is_ascii_digit());
        let mut end = at;
        while let Some(last) = end.checked_sub(1) {
            let two = last.checked_sub(1).and_then(|n| thing_at(words, n)).filter(|(_, len)| *len == 2);
            if self.nouns.contains(&singular(&words[last])) || two.or_else(|| thing_at(words, last)).is_some_and(|(thing, _)| self.own(thing)) {
                return true;
            }
            // `inv` of `inv-9`, `USD` of `USD 49`, and the `of` before either.
            let numbers = end < at && (words[last] == "of" || (digits(end) && !STOPS.contains(&words[last].as_str())));
            if !(digits(last) || numbers || ["number", "no", "nr", "id", "ref", "reference"].contains(&words[last].as_str())) {
                return false;
            }
            end = last;
        }
        false
    }

    /// Whether it speaks of a draft where the call leaves none: `to draft` and
    /// `as a draft` always, and any at all by a verb that does not itself say
    /// that it goes live (`Create the draft invoice`, not `Approve` it).
    fn stays_draft(&self, words: &[String], about: &[String]) -> bool {
        const GOES_LIVE: [&str; 14] = ["approve", "authorise", "authorize", "issue", "finalise", "finalize", "submit", "post", "publish", "send", "email", "open", "deliver", "accept"];
        let draft = |words: &[String], at: usize| hosted::form_of(&words[at], "draft");
        let left = |words: &[String]| (1..words.len()).any(|at| draft(words, at) && (0..at).rev().find(|before| !ARTICLES.contains(&words[*before].as_str())).is_some_and(|before| ["to", "as", "into", "stay", "stays", "remain", "remains"].contains(&words[before].as_str())));
        // `Prepare and create` leaves a draft as `Create` does.
        let goes = |at: usize| words.get(at).is_some_and(|word| GOES_LIVE.iter().any(|verb| does(word, verb)));
        let live = self.off || goes(0) || (words.get(1).is_some_and(|w| w == "and") && goes(2));
        left(words) || left(about) || (self.drafts && !live && [words, about].iter().any(|words| (0..words.len()).any(|at| draft(words, at))))
    }
}

/// What stands before a word: what joins it to the one before, which is space
/// in a line or an apostrophe (`Acme's`), or a hyphen (`write-off`); or anything
/// else, which sets it apart, as the text's beginning does.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Gap {
    Space,
    Hyphen,
    Break,
}

/// The gap before each of a text's words ([`tokens`]). Only what is known to
/// join two words does: any other mark, or more than one, sets them apart.
fn gaps(text: &str) -> Vec<Gap> {
    const HYPHENS: [&str; 4] = ["-", "\u{2010}", "\u{2011}", "\u{2013}"];
    const LINES: [char; 7] = ['\n', '\r', '\u{b}', '\u{c}', '\u{85}', '\u{2028}', '\u{2029}'];
    let mut out = Vec::new();
    let (mut gap, mut inside) = (String::new(), false);
    for c in text.chars() {
        if !c.is_alphanumeric() {
            gap.push(c);
            inside = false;
        } else if !std::mem::replace(&mut inside, true) {
            out.push(match gap.as_str() {
                _ if out.is_empty() => Gap::Break,
                "'" | "\u{2019}" => Gap::Space,
                hyphen if HYPHENS.contains(&hyphen) => Gap::Hyphen,
                space if space.chars().all(|c| c.is_whitespace() && !LINES.contains(&c)) => Gap::Space,
                _ => Gap::Break,
            });
            gap.clear();
        }
    }
    out
}

/// A thing with its article.
fn a(thing: &str) -> String {
    format!("{} {thing}", if thing.starts_with(['a', 'e', 'i', 'o', 'u']) { "an" } else { "a" })
}

/// Whether a word says to do this verb.
fn does(word: &str, verb: &str) -> bool {
    hosted::form_of(word, verb) && (word == verb || !(word.ends_with("ed") || word == "sent" || word == "paid"))
}

/// The words of a tool's name past its leading verb, singular: what an
/// approval of it names.
pub fn nouns_of(tool: &str) -> Vec<String> {
    let words = name_words(tool);
    const LEADS: [&str; 28] = [
        "create", "update", "delete", "get", "trigger", "start", "complete", "install", "generate", "send", "email", "void", "authorise", "authorize", "remove", "add", "set", "approve", "cancel", "clone", "run", "post", "publish", "put", "patch", "resend", "archive", "deactivate",
    ];
    let start = words.iter().take_while(|w| LEADS.contains(&w.as_str())).count();
    let nouns: Vec<String> = words[start.min(words.len())..].iter().map(|w| singular(w)).filter(|w| !w.is_empty()).collect();
    if nouns.is_empty() {
        words.iter().map(|w| singular(w)).collect()
    } else {
        nouns
    }
}

const ARTICLES: [&str; 8] = ["the", "a", "an", "this", "that", "its", "their", "our"];
/// The words that end what a verb is done to, and begin what it is for.
const STOPS: [&str; 25] = ["about", "for", "to", "of", "from", "on", "in", "with", "by", "at", "because", "so", "if", "until", "when", "while", "and", "or", "but", "per", "via", "against", "under", "after", "before"];

/// The thing the words at `at` name, and how many they are.
fn thing_at(words: &[String], at: usize) -> Option<(&'static str, usize)> {
    let one = singular(words.get(at)?);
    let next = words.get(at + 1).map(|w| singular(w)).unwrap_or_default();
    if one == "credit" && next == "card" {
        return None;
    }
    let two = format!("{one} {next}");
    let of = |said: &str| THINGS.iter().find(|(_, names, _)| names.contains(&said)).map(|(thing, ..)| *thing);
    of(&two).map(|thing| (thing, 2)).or_else(|| of(&one).map(|thing| (thing, 1)))
}

/// The thing the words from `from` say something is done to, where, and how
/// many words name it: the last one named before what it is for (`the
/// subscription invoice`, `the invoice payment`), but a refund among them makes
/// it one. `of`: whether one named only past an `of` is it.
fn object(words: &[String], from: usize, of: bool) -> Option<(&'static str, usize, usize)> {
    let mut found: Option<(&'static str, usize, usize)> = None;
    let mut at = from;
    while let Some(word) = words.get(at) {
        // `The email of the signer` is the signer's.
        if STOPS.contains(&word.as_str()) && !(of && word == "of" && found.is_none()) {
            break;
        }
        match thing_at(words, at) {
            Some((thing, len)) => {
                if found.is_none_or(|(thing, ..)| thing != "refund") {
                    found = Some((thing, at, len));
                }
                at += len;
            }
            None => at += 1,
        }
    }
    found
}

/// A text's words as it is written, each with the place of its first token.
fn pieces(text: &str) -> Vec<(&str, usize)> {
    let mut at = 0;
    let mut out = Vec::new();
    for piece in text.split_whitespace() {
        let len = tokens(piece).len();
        if len > 0 {
            out.push((piece, at));
        }
        at += len;
    }
    out
}

/// Whether an action names, past its verb, something it is done to that may be
/// anything (`Remove Dana`): not where it says no more than a number, an amount
/// or what it is for (`Authorise`, `Authorise inv-9 for Acme`). `takes_back`:
/// the target of one that calls a thing off, which says its numbers too, and
/// for which any other word is a thing.
fn has_object(action: &str, start: usize, takes_back: Option<&str>) -> bool {
    const NONE: [&str; 11] = ["the", "a", "an", "this", "that", "it", "them", "these", "those", "now", "please"];
    let digits = |piece: &str| piece.contains(|c: char| c.is_ascii_digit());
    let pieces: Vec<&str> = pieces(action).into_iter().filter(|(_, at)| *at >= start).map(|(piece, _)| piece).collect();
    for (n, piece) in pieces.iter().enumerate() {
        let word = tokens(piece).swap_remove(0);
        if STOPS.contains(&word.as_str()) {
            return takes_back.is_some();
        }
        let number = digits(piece) && takes_back.is_none_or(|target| super::names_id(target, piece));
        let currency = piece.len() == 3 && piece.chars().all(|c| c.is_ascii_uppercase()) && pieces.get(n + 1).is_some_and(|next| digits(next)) && takes_back.is_none();
        if !(number || currency || NONE.contains(&word.as_str())) {
            return true;
        }
    }
    false
}

/// Whether, past the thing named at `at` in `len` words, the action goes on to
/// name a part of it (`Delete the invoice attachment`, `the contact's phone`):
/// anything but which one it is, by a number or a name the target has too, or how
/// it stands.
fn trails(action: &str, at: usize, len: usize, target: &str) -> bool {
    const ALLOWED: [&str; 22] = ["number", "no", "nr", "id", "ref", "reference", "now", "again", "today", "yesterday", "please", "entirely", "completely", "permanently", "sent", "that", "which", "we", "i", "they", "you", "already"];
    let words = tokens(action);
    if words.get(at + len).is_some_and(|w| w == "s") {
        return true;
    }
    for (piece, first) in pieces(action).into_iter().filter(|(_, first)| *first >= at + len) {
        let word = words[first].as_str();
        if STOPS.contains(&word) || ["that", "which", "we", "i", "they", "you"].contains(&word) {
            return false;
        }
        // A capital alone shows no name (`Remove invoice Attachment`).
        let name = piece.starts_with(|c: char| c.is_uppercase()) && super::names_id(target, piece.trim_matches(|c: char| !c.is_alphanumeric()));
        if !(name || piece.contains(|c: char| c.is_ascii_digit()) || ALLOWED.contains(&word) || word.ends_with("ed")) {
            return true;
        }
    }
    false
}

/// Where a text's `wrong` is only of what some goods are like (`wrong-size
/// parts`), each by how many words there are from it to the end: joined by a
/// hyphen to a quality goods have (`the wrong model agency` is a wrong agency),
/// with goods and nothing else named straight after. Nothing past them may be of
/// money, of a record, of whom it is to or a name.
fn misfits(text: &str) -> Vec<usize> {
    const QUALITIES: [&str; 17] = ["size", "sized", "shape", "shaped", "colour", "coloured", "color", "colored", "fit", "fitting", "length", "width", "height", "style", "model", "voltage", "gauge"];
    const GOODS: [&str; 73] = [
        "part", "item", "good", "unit", "parcel", "package", "shipment", "stock", "inventory", "inventories", "supply", "supplies", "material", "component", "hardware", "equipment", "product", "merchandise", "replacement", "spare", "sample", "box", "boxes", "crate", "pallet", "carton", "container",
        "chair", "desk", "table", "shelf", "shelves", "cabinet", "door", "window", "furniture", "tool", "cable", "pipe", "tube", "valve", "pump", "motor", "battery", "batteries", "bulb", "screw", "bolt", "tile", "panel", "tyre", "tire", "wheel", "filter", "frame", "screen", "kit", "pack", "set",
        "garment", "shirt", "shoe", "boot", "glove", "jacket", "dress", "dresses", "uniform", "apparel", "clothing", "clothes", "fabric", "label",
    ];
    const NOT_GOODS: [&str; 87] = [
        "account", "amount", "sum", "total", "subtotal", "balance", "price", "value", "figure", "rate", "fee", "charge", "cost", "tax", "vat", "gst", "currency", "money", "fund", "cash", "cheque", "check", "debit", "debt", "loan", "remittance", "wire", "payroll", "salary", "wage", "rent", "wallet", "usd", "eur", "gbp",
        "payee", "payer", "recipient", "beneficiary", "beneficiaries", "sender", "receiver", "creditor", "debtor", "bank", "iban", "bic", "swift", "routing", "sort", "code", "number", "reference", "ref", "card", "record", "ledger",
        "customer", "client", "supplier", "vendor", "merchant", "contractor", "contact", "company", "companies", "agency", "agencies", "studio", "firm", "entity", "entities", "person", "people", "party", "parties", "landlord", "tenant", "employee", "employer", "staff", "worker", "owner", "seller", "buyer", "shop", "store",
    ];
    const ENDS: [&str; 11] = ["that", "which", "again", "now", "today", "yesterday", "already", "last", "this", "late", "early"];
    const DATES: [&str; 19] = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
    let (words, gaps) = (tokens(text), gaps(text));
    let capital: Vec<bool> = text.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).map(|w| w.starts_with(char::is_uppercase)).collect();
    let is = |all: &[&str], n: usize| all.contains(&words[n].as_str()) || all.contains(&singular(&words[n]).as_str());
    let only_goods = |at: usize| {
        let joined = words.get(at + 1).is_some_and(|word| QUALITIES.contains(&word.as_str())) && gaps[at + 1] == Gap::Hyphen;
        let past = (at + 2..words.len()).find(|n| gaps[*n] != Gap::Space || capital[*n] || !is(&GOODS, *n)).unwrap_or(words.len());
        let ends = words.get(past).is_none_or(|next| STOPS.contains(&next.as_str()) || ENDS.contains(&next.as_str()));
        joined && past > at + 2 && ends && (at + 2..words.len()).all(|n| !is(&NOT_GOODS, n) && thing_at(&words, n).is_none() && (!capital[n] || DATES.contains(&words[n].as_str())))
    };
    (0..words.len()).filter(|at| words[*at] == "wrong" && only_goods(*at)).map(|at| words.len() - at).collect()
}

/// A word that makes an action a statement (`Invoice Acme is on hold`, `Payment
/// to Acme was returned`, `Record the payment lapsed`), wherever past `from` it
/// stands: but for one about a thing the action names (`the invoice that was
/// agreed`, `the returned payment`). That the operation's own thing went wrong
/// is one there too (`the payment that was returned`), and that it came or
/// cleared is not (`the invoice that arrived today`). `thing`: where the thing
/// is named; `text`: what the words are of, which may say more before them.
fn stands<'w>(says: &Says, text: &str, words: &'w [String], from: usize, thing: Option<usize>) -> Option<&'w str> {
    const IS: [&str; 14] = ["is", "are", "was", "were", "has", "have", "had", "will", "would", "did", "does", "got", "gets", "stays"];
    const WRONG: [&str; 9] = ["lapsed", "returned", "missed", "lost", "expired", "dishonoured", "dishonored", "disputed", "unpaid"];
    const WENT: [&str; 5] = ["cleared", "arrived", "came", "went", "succeeded"];
    // What makes one of those a wrong one, wherever in its clause (`came right back`, `went sadly missing`).
    const ASTRAY: [&str; 9] = ["back", "missing", "astray", "wrong", "bad", "nowhere", "awry", "amiss", "sour"];
    // Each begins what is said of a thing, or why, and one verb after it is its.
    const WHICH: [&str; 22] = ["that", "which", "who", "whom", "whose", "what", "where", "as", "it", "they", "we", "because", "so", "if", "until", "when", "while", "after", "before", "since", "i", "you"];
    const SAID: [&str; 7] = ["made", "sent", "paid", "gave", "got", "took", "bought"];
    // Those that go on with the clause they stand in (`the payment that we lost`).
    const GOES_ON: [&str; 7] = ["it", "they", "we", "i", "you", "as", "since"];
    // What these say, they say only with one of those (`has gone missing`).
    const TURNED: [&str; 2] = ["come", "gone"];
    const WHEN: [&str; 9] = ["again", "now", "today", "yesterday", "already", "last", "this", "late", "early"];
    // Before one of those, each is of how a thing went, not of what it is like.
    const HOW: [&str; 4] = ["right", "straight", "sadly", "very"];
    // Not what another thing is like: `for` says what for (`that came in for
    // missing parcels`), and past `from`, or an `and` or `then` past `for`, only
    // a word with none after it is of how it went (`that went from Acme right
    // back`, not `from back office`), as is one past `for` with [`HOW`] before it
    // (`for Acme right back`, not `for very bad debt`). `To the wrong account` is
    // wrong wherever it is, but not `for wrong-size parts` ([`misfits`]).
    let goods = misfits(text);
    let astray = |at: usize| {
        let mut past = "";
        for n in at + 1..words.len() {
            let word = words[n].as_str();
            if WHICH.contains(&word) && !GOES_ON.contains(&word) {
                break;
            }
            past = match word {
                "for" | "from" => word,
                "but" => "",
                "and" | "then" if past == "for" => "from",
                _ => past,
            };
            let like = ARTICLES.contains(&words[n - 1].as_str()) || ["his", "her", "s"].contains(&words[n - 1].as_str());
            let last = words.get(n + 1).is_none_or(|next| [&STOPS[..], &WHICH, &WHEN].iter().any(|all| all.contains(&next.as_str())));
            let how = HOW.contains(&words[n - 1].as_str());
            let wrong = word == "wrong" && !(past == "for" && goods.contains(&(words.len() - n)));
            if ASTRAY.contains(&word) && (wrong || (!like && (past.is_empty() || (last && (past == "from" || how))))) {
                return true;
            }
        }
        false
    };
    // `own`: in a clause of the operation's own thing.
    let (mut its, mut own, mut last) = (false, false, None);
    // `helped`: past its `has`; `other`: past a word that brings in another thing
    // (`that came in for parcels gone missing`).
    let (mut helped, mut other) = (false, false);
    for at in from.max(1)..words.len() {
        let (word, before) = (words[at].as_str(), words[at - 1].as_str());
        if WHICH.contains(&word) {
            // `Record that payment cleared` says that it did.
            its = !(word == "that" && at == from);
            own = (own && GOES_ON.contains(&word)) || (["that", "which", "who"].contains(&word) && says.just_named(words, at));
            if !GOES_ON.contains(&word) {
                (helped, other) = (false, false);
            }
            continue;
        }
        if IS.contains(&word) {
            (helped, other) = (true, false);
        } else if STOPS.contains(&word) {
            other = !helped && !["and", "or", "but"].contains(&word);
        }
        // `was returned` is one verb, and so is `has been lost`.
        let same = last == Some(at - 1);
        if same && ["been", "being", "already", "since"].contains(&word) {
            last = Some(at);
            continue;
        }
        // What a thing is like stands before it: `the lost parcel`.
        let like = ARTICLES.contains(&before) || STOPS.contains(&before) || ["his", "her", "all", "each", "any", "s"].contains(&before);
        let its_own = own && ["and", "or", "but", "that", "all"].contains(&before);
        let turned = TURNED.contains(&word) && ((own && !other) || says.just_named(words, at));
        let wrong = WRONG.contains(&word) || ((WENT.contains(&word) || turned) && astray(at));
        let went = (wrong || WENT.contains(&word)) && (own || thing.is_some_and(|thing| at > thing)) && (!like || its_own);
        if wrong && went && own {
            return Some(word);
        }
        // `That has cleared` and `that was made and cleared` are one clause, but
        // `the payment that Acme made cleared` says that it did.
        let goes_on = if own { (same && !before.ends_with("ed") && !SAID.contains(&before)) || ["and", "or", "but"].contains(&before) } else { same };
        if went && goes_on {
            last = Some(at);
        } else if IS.contains(&word) || went {
            if !std::mem::take(&mut its) {
                return Some(word);
            }
            last = Some(at);
        } else if its && !like && (word.ends_with("ed") || SAID.contains(&word)) {
            its = false;
            last = Some(at);
        }
    }
    None
}

/// The verbs that say a thing is not to go ahead, did not, or is taken back.
const REFUSES: [&str; 49] = [
    "abandon", "abort", "annul", "avoid", "block", "bounce", "cancel", "cease", "contest", "decline", "defer", "delay", "delete", "deny", "disallow", "disapprove", "dismiss", "end", "fail", "forbid", "freeze", "halt", "hold", "invalidate", "keep",
    "nullify", "oppose", "overturn", "pause", "postpone", "prevent", "refuse", "reject", "remove", "repeal", "rescind", "retract", "revoke", "skip", "stall", "stop", "suspend", "terminate", "unapprove", "undo", "uncollectible", "void", "withdraw", "withhold",
];

/// Whether a word is a form of one of them (`hold`, `holds`, `holding`,
/// `held`), or the noun of one (`cancellation`, `rejection`).
fn refuses(word: &str) -> bool {
    const IRREGULAR: [(&str, &str); 32] = [
        ("held", "hold"), ("kept", "keep"), ("froze", "freeze"), ("frozen", "freeze"), ("withheld", "withhold"), ("withdrawn", "withdraw"), ("withdrew", "withdraw"), ("forbidden", "forbid"), ("undone", "undo"), ("undid", "undo"), ("cancellation", "cancel"),
        ("cancelation", "cancel"), ("deletion", "delete"), ("removal", "remove"), ("revocation", "revoke"), ("stoppage", "stop"), ("annulment", "annul"), ("blockage", "block"), ("denial", "deny"), ("disapproval", "disapprove"), ("dismissal", "dismiss"),
        ("failure", "fail"), ("invalidation", "invalidate"), ("postponement", "postpone"), ("prevention", "prevent"), ("refusal", "refuse"), ("rejection", "reject"), ("rescission", "rescind"), ("retraction", "retract"), ("suspension", "suspend"),
        ("termination", "terminate"), ("withdrawal", "withdraw"),
    ];
    let one = |word: &str| REFUSES.iter().any(|v| hosted::form_of(word, v)) || IRREGULAR.iter().any(|(form, _)| *form == word);
    one(word) || word.strip_suffix('s').is_some_and(|noun| noun.ends_with("ion") && one(noun))
}

/// Whether a word says the thing is taken back (`reverse`, `reversal`).
fn reverses(word: &str) -> bool {
    word.starts_with("revers")
}

/// Whether the word at `at` says a thing is called off, or not to go ahead.
fn opposes(words: &[String], at: usize) -> bool {
    let word = words[at].as_str();
    // The books' own, and a trade's: `the year end`, `front-end work`, `the quarter ending 31 March`,
    // `deferred revenue`.
    let of_a_period = hosted::form_of(word, "end") && at.checked_sub(1).is_some_and(|before| ["year", "month", "quarter", "period", "week", "day", "term", "half", "front", "back"].contains(&words[before].as_str()));
    let of_the_books = word == "deferred" && words.get(at + 1).is_some_and(|next| ["revenue", "income", "tax", "expense", "expenses", "cost", "costs"].contains(&next.as_str()));
    !of_a_period && !of_the_books && refuses(word)
}

/// Whether the word at `at` only says what the thing after it is like (`the
/// cancelled order`, `cancelled order 1042`), and nothing of what is done:
/// never one that says how a thing stands (`the invoice is a declined one`,
/// `invoice declined for order 1042`).
fn described(words: &[String], at: usize) -> bool {
    const BEFORE: [&str; 13] = ["the", "a", "an", "this", "that", "its", "their", "our", "his", "her", "all", "each", "s"];
    const STANDS: [&str; 13] = ["is", "are", "was", "were", "be", "been", "being", "as", "stays", "remains", "becomes", "gets", "got"];
    const AFTER: [&str; 21] = ["and", "as", "at", "because", "but", "by", "due", "for", "from", "if", "in", "of", "on", "one", "or", "per", "pending", "to", "until", "while", "with"];
    const KINDS: [&str; 16] = ["booking", "bookings", "charge", "cheque", "delivery", "event", "invoice", "item", "items", "order", "orders", "payment", "purchase", "shipment", "subscription", "trip"];
    let word = words[at].as_str();
    let participle = word.ends_with("ed") || ["held", "kept", "frozen", "withheld", "withdrawn", "forbidden", "undone"].contains(&word);
    let Some(next) = words.get(at + 1).map(String::as_str) else { return false };
    let before = at.checked_sub(1).map(|b| words[b].as_str()).unwrap_or_default();
    let stands = at.checked_sub(2).is_some_and(|b| STANDS.contains(&words[b].as_str()));
    participle && !AFTER.contains(&next) && ((BEFORE.contains(&before) && !stands) || (at == 1 && KINDS.contains(&next)))
}

/// A text with each company's name that may read as something said (`No Frills
/// Ltd`, `Reverse Logistics Ltd`, `Acme Holding`) put as one that does not. It
/// is a name only where all of this holds, so that no sentence passes for one:
/// it stands where a name does (after `for`, `to`, `from`..., after `Pay` or
/// `Invoice`, or beginning a `target` or a part of one), each of its words has
/// a capital in a text that is not all capitals, it ends as a company's does,
/// and nothing in it names what a call does. In an action, one with a word that
/// denies or takes back is a name only where the member is shown the very same
/// (`shown`: the target, one part of it between commas, then the facts, one of
/// them whole): `to Cancel Acme Ltd` may be an order. One past its first word may
/// name a thing (`Global Payments Inc`), where a legal suffix ends it and no
/// word of it denies or takes back, and in an action where it is shown too.
///
/// An action's `Will` before a surname (`Invoice Will Turner`) is a name too.
fn unnamed(text: &str, target: bool, shown: &[&str]) -> String {
    const LEGAL: [&str; 23] = ["ltd", "limited", "inc", "incorporated", "llc", "llp", "plc", "corp", "corporation", "gmbh", "ag", "ab", "bv", "nv", "oy", "ou", "o\u{fc}", "sarl", "srl", "pty", "pte", "pvt", "kk"];
    const LOOSE: [&str; 3] = ["group", "holding", "holdings"];
    const INTRODUCES: [&str; 7] = ["for", "to", "from", "with", "by", "of", "at"];
    const TO_WHOM: [&str; 6] = ["pay", "invoice", "bill", "credit", "remind", "nudge"];
    const WORDS_MOST: usize = 6;
    // Where all is in capitals, they show no name.
    if !text.contains(|c: char| c.is_lowercase()) {
        return text.to_owned();
    }
    let mut spans: Vec<(usize, usize)> = Vec::new();
    let mut from = None;
    for (at, c) in text.char_indices().chain([(text.len(), ' ')]) {
        match (c.is_alphanumeric(), from) {
            (true, None) => from = Some(at),
            (false, Some(start)) => {
                spans.push((start, at));
                from = None;
            }
            _ => {}
        }
    }
    let word = |n: usize| &text[spans[n].0..spans[n].1];
    let low = |n: usize| word(n).to_lowercase();
    let gap = |n: usize| &text[spans[n - 1].1..spans[n].0];
    let odd = |word: &str| word == "no" || refuses(word) || reverses(word);
    let plain = |word: &str| {
        let one = [word.to_owned()];
        !odd(word) && !hosted::denies(word) && !STOPS.contains(&word) && !ARTICLES.contains(&word) && thing_at(&one, 0).is_none() && !["do", "one", "body", "pay", "send", "sign"].contains(&word)
    };
    let introduced = |first: usize| match first.checked_sub(1) {
        None => target,
        Some(before) if gap(first).trim().is_empty() => INTRODUCES.contains(&low(before).as_str()) || (!target && before == 0 && TO_WHOM.iter().any(|verb| does(&low(before), verb))),
        Some(_) => target && gap(first).trim_end().ends_with([',', '(', ':', ';', '\u{2014}', '\u{b7}']),
    };
    let capital = |n: usize| word(n).starts_with(|c: char| c.is_uppercase() || c.is_ascii_digit());
    let same = |first: usize, last: usize| {
        let name = &text[spans[first].0..spans[last].1];
        let Some((target, facts)) = shown.split_first() else { return false };
        let part = |(at, _): (usize, &str)| {
            let (before, after) = (target[..at].trim_end(), target[at + name.len()..].trim_start_matches('.').trim_start());
            (before.is_empty() || before.ends_with(',')) && (after.is_empty() || after.starts_with(','))
        };
        facts.iter().any(|fact| fact.trim().trim_end_matches('.') == name) || target.match_indices(name).any(part)
    };
    // Where a company's name ends, if one begins here.
    let ends = |first: usize| -> Option<usize> {
        let lead = low(first);
        if !introduced(first) || !capital(first) || !(odd(&lead) || plain(&lead)) {
            return None;
        }
        let (mut doubt, mut things) = (odd(&lead), false);
        let is = |last: usize, doubt: bool| Some(last).filter(|last| target || !doubt || same(first, *last));
        for n in first + 1..spans.len().min(first + WORDS_MOST) {
            let end = low(n);
            let legal = LEGAL.contains(&end.as_str());
            if !capital(n) || !([" ", " & ", "-"].contains(&gap(n)) || (legal && gap(n) == ", ")) {
                return None;
            }
            if legal && things {
                let shows = || same(first, n) && text[spans[first].0..spans[n].1].contains(|c: char| c.is_lowercase());
                return (!doubt && (target || shows())).then_some(n);
            }
            // `No Ltd` and `Hold Group` are no names of one.
            if (legal && (n > first + 1 || !odd(&lead))) || (!things && LOOSE.contains(&end.as_str()) && !odd(&lead) && !spans.get(n + 1).is_some_and(|_| LEGAL.contains(&low(n + 1).as_str()))) {
                return is(n, doubt);
            }
            // `Acme Holding Ltd` is only a holding.
            let holding = LOOSE.contains(&end.as_str());
            // Money going back is never only a name.
            let begins = n == first + 1 && thing_at(&[lead.clone(), end.clone()], 0).is_some();
            let thing = !begins && thing_at(std::slice::from_ref(&end), 0).is_some_and(|(thing, _)| thing != "refund");
            if !plain(&end) && !odd(&end) && !holding && !thing {
                return None;
            }
            things |= thing;
            doubt |= odd(&end) && !holding;
        }
        None
    };
    // A sentence in capitals (`Payment Will Be Made`) gives no name either.
    let will = |n: usize| {
        const VERBS: [&str; 10] = ["be", "have", "not", "never", "go", "get", "do", "now", "soon", "then"];
        let lower = text.split_whitespace().skip(1).any(|piece| piece.chars().all(|c| c.is_lowercase()));
        !target && word(n) == "Will" && introduced(n) && n + 1 < spans.len() && gap(n + 1) == " " && capital(n + 1) && plain(&low(n + 1)) && !VERBS.contains(&low(n + 1).as_str()) && (lower || same(n, n + 1))
    };
    let (mut out, mut done, mut n) = (String::with_capacity(text.len()), 0, 0);
    while n < spans.len() {
        match ends(n).or_else(|| Some(n).filter(|n| will(*n))) {
            Some(last) => {
                out.push_str(&text[done..spans[n].0]);
                out.push_str("Acme");
                done = spans[last].1;
                n = last + 1;
            }
            None => n += 1,
        }
    }
    out.push_str(&text[done..]);
    out
}

#[cfg(test)]
mod tests {
    use serde_json::{json, Value};

    use super::super::{classify_bigcapital, classify_docusign, classify_xero, Gate, Need};

    fn need(gate: Gate) -> Need {
        match gate {
            Gate::Held(need) => need,
            Gate::Pass => panic!("passed"),
        }
    }

    fn fits(need: &Need, action: &str, target: &str) -> Result<(), String> {
        need.says.as_ref().expect("told by its verbs").fits(&need.op, action, target, &[])
    }

    fn docusign(tool: &str) -> Need {
        need(classify_docusign(tool, &json!({})))
    }

    fn xero(tool: &str) -> Need {
        need(classify_xero(tool, &json!({})))
    }

    fn xero_as(tool: &str, args: Value) -> Need {
        need(classify_xero(tool, &args))
    }

    fn books(words: &str) -> Need {
        need(classify_bigcapital(&words.split_whitespace().map(str::to_owned).collect::<Vec<_>>()))
    }

    /// Every case that does not come out as it says, at once.
    fn check(cases: &[(Need, &str, &str, bool)]) {
        let wrong: Vec<String> = cases.iter().filter_map(|(need, action, target, said)| Some((need, action, target, fits(need, action, target))).filter(|(.., got)| got.is_ok() != *said)).map(|(need, action, target, got)| format!("{}: {action:?} / {target:?}: {got:?}", need.op)).collect();
        assert!(wrong.is_empty(), "{} wrong:\n{}", wrong.len(), wrong.join("\n"));
    }

    /// For each operation: what says it, and side by side what says another,
    /// the opposite, or how the thing stands, so what lets one through never
    /// lets the other.
    #[test]
    #[rustfmt::skip]
    fn an_action_says_its_operation_by_a_verb_of_its_own() {
        let cases: &[(Need, &[&str], &[&str])] = &[
            (docusign("createEnvelope"), &["Send the NDA for signature", "Sign and send the NDA", "Create and send the NDA", "Send the NDA again for signature", "Send the NDA", "Sending the draft NDA to Dana", "Send the invoice for signature"],
                &["Hold the NDA, send later", "Do not send the NDA", "Void the NDA sent to Dana", "Stop sending the NDA", "Approve holding the signature request", "NDA to send", "Send no NDA", "Send a reminder to Dana", "Remind Dana about the NDA", "Set the NDA to sent", "Create the envelope", "Create and void the NDA", "Send the NDA as a draft", "Sent the NDA", "Confirm the NDA was sent", "Send the voided NDA", "Send the rejected envelope", "Send Dana the voided NDA", "Send the NDA and the voided agreement"]),
            (docusign("sendReminder"), &["Remind Dana about the NDA", "Remind the signers", "Resend the NDA", "Send a reminder to Dana", "Send Dana a reminder"], &["Stop the reminder", "Block the reminder", "Skip reminding Dana", "Never remind Dana", "Send the NDA", "Void the reminder"]),
            (docusign("updateEnvelopeRecipients"), &["Change the signers", "Add Sam as a signer", "Correct the envelope", "Change the email of the signer"], &["Keep the signers", "Remove the signer", "Reject the signer change", "Don't change the signers", "Add a reminder to the envelope", "Send the envelope"]),
            (docusign("voidEnvelope"), &["Void the envelope", "Cancel the envelope", "Void the NDA sent to Dana", "voidEnvelope env-1", "Run voidEnvelope env-1", "Delete the draft envelope", "Remove the envelope", "Revoke envelope env-1"],
                &["Cancel the hold on the envelope", "Keep the voided envelope", "Send the voided envelope again", "Voided envelope", "Do not void the envelope", "Envelope to void", "Stop voiding the envelope", "Cancel the reminder", "Remove the signer", "voidEnvelope is on hold", "Remove Dana from envelope env-1", "Delete the attachment from envelope env-1", "Delete the envelope attachment", "Cancel the NDA", "Void the payment"]),
            (docusign("triggerWorkflow"), &["Start the onboarding workflow", "Run triggerWorkflow", "triggerWorkflow for Acme", "Triggering the workflow", "Start the workflow for the cancelled order"],
                &["Pause the onboarding workflow", "Block the workflow", "Workflow for onboarding", "Stop the workflow", "Never start the workflow", "Approve pausing the workflow", "Hold triggerWorkflow", "Start the reversal of the workflow", "Start the cancelled workflow", "Update the workflow", "Start the task"]),
            (docusign("rejectDocument"), &["Reject the document", "Run rejectDocument", "rejectDocument doc-1"], &["Approve the document", "Accept the document", "Update the document", "Don't reject the document", "Approve the rejection of the document"]),
            (docusign("removeMember"), &["Remove the member", "Run removeMember"], &["Add the member", "Cancel the removal of the member"]),
            (xero("create_invoice"), &["Invoice Acme for consulting", "Create the invoice", "Raise an invoice for Acme", "Approve the invoice", "Bill from Northwind", "Invoice Acme's subscription", "Create the subscription invoice", "Review and approve the invoice", "Create and authorise the draft invoice", "Prepare and issue the draft invoice", "Invoice Will Turner for consulting", "Invoice for Acme", "Invoice Acme for the front-end work"],
                &["Set invoice inv-9 to draft", "Create a draft invoice", "Create the invoice as a draft", "Invoice Acme, as a draft", "Create a cancelled invoice", "Create a credit note", "Create the invoice refund", "Create the invoice payment", "Confirm the invoice", "Email the invoice", "Update the invoice", "Invoice Acme is on hold", "Invoice bounced", "Invoice the cancelled invoice", "Bill the voided bill", "Prepare and create the draft invoice", "Review and create the draft invoice", "Invoice for Acme was already sent", "Invoice Acme for a refund"]),
            (xero_as("create_invoice", json!({ "Status": "AUTHORISED" })), &["Authorise the invoice", "Create the invoice"], &["Submit the invoice", "Post the invoice", "Send the invoice"]),
            (xero_as("create_invoice", json!({ "Status": "SUBMITTED" })), &["Submit the invoice for approval"], &["Submit the quote"]),
            (xero("create_manual_journal"), &["Post the accrual journal", "Create the journal", "Post the draft journal"], &["Create the draft journal", "Prepare and create the draft journal", "Submit the journal"]),
            (xero("update_invoice"), &["Update invoice inv-9", "Change the invoice's due date", "Correct the bill"],
                &["Set invoice inv-9 to draft", "Update invoice inv-9 to draft", "Change the invoice back to a draft", "Update the draft invoice", "Authorise invoice inv-9", "Void invoice inv-9", "Update the contact", "Update the invoice to void", "Review and update the draft invoice", "Check and update the draft invoice", "Update the invoice that is on hold"]),
            (xero_as("update_invoice", json!({ "Status": "AUTHORISED" })), &["Authorise invoice inv-9", "Approve the draft invoice", "Issue the invoice"], &["Update invoice inv-9", "Change the invoice", "Set invoice inv-9 to draft", "Submit the invoice", "update_invoice inv-9", "Run update_invoice"]),
            (xero_as("update_quote", json!({ "Status": "SENT" })), &["Send the quote", "Email the quote to Acme"], &["Update the quote", "Accept the quote", "Set the quote to sent"]),
            (xero_as("update_invoice", json!({ "Status": "VOIDED" })), &["Void invoice inv-9", "Cancel the invoice"], &["Update invoice inv-9", "update_invoice inv-9", "Authorise invoice inv-9"]),
            (xero("authorise_invoice"), &["Authorise invoice inv-9", "Approve the invoice", "Invoice Acme for consulting", "Authorise invoice no. 12", "Authorise the draft invoice", "Authorise the invoice for the year ending 31 December", "Approve the subscription invoice", "Invoice Acme for the cotton T-shirt", "Issue the invoice for the cancelled order", "Authorise the invoice that was agreed", "Authorise that invoice", "Authorise the invoice for the work that was done", "Authorise invoice inv-9 as it was agreed", "Authorise invoice inv-9 for Acme Holding"],
                &["Set invoice inv-9 to draft", "Authorise invoice inv-9 as a draft", "Email the invoice", "Reject invoice inv-9", "Hold invoice inv-9", "Void invoice inv-9", "Invoice Acme is on hold", "Keep the invoice as a draft", "Write off the invoice", "Close the invoice", "Confirm the rejection of the invoice", "Approve the withdrawal of the invoice", "Approve ending the invoice", "Approve undoing the invoice",
                    "Confirm the termination of the invoice", "Confirm the declined invoice", "Invoice voided yesterday", "Invoice payment for Acme", "Approve the invoice refund", "Approve no invoice", "Create a cancelled invoice", "Confirm the invoice is a declined one", "Authorise and email the invoice", "Authorise or reject the invoice", "Authorise the invoice for Acme holding", "Authorise that the invoice was wrong", "Authorise invoice inv-9 for a refund", "Invoice the cancelled invoice", "Authorise the invoice that Acme sent is late"]),
            (xero("email_invoice"), &["Email the invoice", "Send invoice inv-9 to Acme"], &["Set invoice inv-9 to draft", "Set invoice inv-9 to sent", "Authorise the invoice", "Send a reminder about the invoice", "Send the quote", "Confirm the invoice was sent"]),
            (xero("create_payment"), &["Pay invoice no. 12", "Pay invoice inv-9", "Make the payment", "Record the payment for invoice inv-9", "Pay the bill", "Payment for invoice inv-9", "Pay Northwind", "Record the payment received from Acme", "Pay the invoice for the failed boiler", "Pay the unpaid invoice", "Pay the invoice for the lost parcel", "Pay Acme for the cancelled order", "Record payment for the returned chair", "Pay Acme for the parcel that was lost", "Pay Will Turner for the chair"],
                &["Confirm the payment bounced", "Confirm the payment", "Confirm the payment was received", "Record the payment bounced", "Record the bounced payment", "Record that the payment cleared", "Record the payment lapsed", "Record the payment returned by the bank", "Payment bounced", "Payment failed for invoice inv-9", "Payment was made", "Make no payment", "Issue a payment refund", "Payment refund for Acme", "Issue a refund payment", "Pay a refund to Acme",
                    "No longer pay the invoice", "Payment reversal for order 1042", "Charge refund for order 1042", "Paid invoice inv-9", "Approve the invoice", "Pay the bounced payment", "Pay the cancelled invoice", "Pay the rejected bill", "Pay Acme for the rejected bill", "Make the payment for the cancelled invoice", "Pay Acme for a refund", "Pay invoice inv-9, already refunded",
                    "Record payment for Acme lapsed", "Record payment for invoice inv-9 returned by the bank", "Record payment for invoice inv-9 dishonored", "Record payment for invoice inv-9 disputed", "Record payment for invoice inv-9 unpaid", "Payment for invoice inv-9 was made", "Payment to Acme was returned",
                    "Record that payment cleared", "Record the payment cleared", "Record that Acme made the payment", "Payment to Acme will be made", "Payment To Acme Will Be Made on Monday"]),
            (xero("confirm_payment"), &["Run confirm_payment", "confirm_payment pay-1"], &["Confirm the payment bounced", "Confirm the payment", "Run confirm_payment refund", "confirm_payment failed"]),
            (xero("create_credit_note"), &["Issue a credit note for the cancelled order", "Credit Acme for the returned chair", "Create a credit note for the voided invoice", "Credit note for Acme", "Credit invoice 12"], &["Reject the credit note", "Issue a credit note refund", "Create the invoice", "Credit card payment"]),
            (xero("void_invoice"), &["Void invoice inv-9", "Delete the draft invoice", "Cancel the voided invoice", "Void invoice number 12 from Acme", "Void the invoice sent to Acme"],
                &["Set invoice inv-9 to draft", "Keep the voided invoice", "Create a cancelled invoice", "Invoice Acme, void later", "Update the invoice to void", "Authorise invoice inv-9", "Don't void invoice inv-9", "Voided invoice inv-9", "Stop voiding the invoice", "Remove void from invoice 12", "Cancel the deletion of invoice 12", "Cancel the reversal of invoice 12", "Void no invoice", "Void the payment", "Delete line 3 of invoice inv-9", "Delete the invoice attachment", "Delete the invoice's attachment", "Remove Dana from invoice inv-9", "Remove invoice Attachment", "Remove the attachment and the invoice"]),
            (xero("delete_contact"), &["Delete the contact", "delete_contact c-77"], &["Delete the block on the contact", "Cancel the deletion of the contact", "Update the contact", "Delete the note on the contact", "Delete the contact's phone number"]),
            (xero("create_bank_transfer"), &["Transfer USD 49 to savings", "Move USD 49 to savings", "Make the transfer to savings", "Make the bank transfer", "Bank transfer to savings"], &["Block the transfer", "Reverse the transfer", "Cancel the transfer", "Approve the reversal of the transfer", "Transfer reversal for tr_1", "Transfer the reversed funds", "Transfer the invoice to Dana"]),
            (xero("create_bank_transaction"), &["Record the deposit from Acme", "Create the bank transaction"], &["Record the bank transfer", "Hold the deposit"]),
            (xero("create_quote"), &["Quote Acme for the kitchen", "Create the quote"], &["Accept the quote", "Create the draft quote", "Decline the quote"]),
            (xero("create_purchase_order"), &["Raise a purchase order for Northwind"], &["Raise an order", "Cancel the purchase order"]),
            (xero("update_contact"), &["Update the bank details of the contact", "Update the address for contact c-77", "Update the Acme contact's bank details", "Change the contact", "Run update_contact"], &["Block the contact", "Keep the contact", "Contact Acme", "Remove the contact", "Update invoice inv-9", "Update invoice inv-9 for contact c-77", "Update Dana", "Don't update the contact", "Approve the rejection of the contact"]),
            (books("journals publish 42"), &["Publish the accrual journal", "Post the accrual journal", "Post the draft journal", "Journal entry for December", "Post the journal for the voided cheque", "Post the year-end journal", "Post the deferred revenue journal"], &["Hold the accrual journal", "Reject the journal", "Reverse the journal", "Do not post the journal", "Set the journal to draft", "Create the journal"]),
            (books("journals create --publish"), &["Publish the accrual journal", "Create the journal", "Post the December accrual journal"], &["Create the draft journal", "Prepare and create the draft journal", "Update the journal"]),
            (books("invoices create --deliver"), &["Invoice Acme", "Bill Acme for consulting", "Create and deliver the invoice", "Issue the invoice"], &["Create the draft invoice", "Bill from Northwind", "Invoice from Northwind", "Hold the invoice"]),
            (xero_as("create_invoice", json!({ "Type": "ACCPAY" })), &["Bill from Northwind", "Enter the bill from Northwind", "Approve the bill"], &["Invoice Acme", "Bill Acme for consulting", "Invoice from Northwind", "Create the invoice"]),
            (xero_as("create_invoice", json!({ "Invoices": [{ "Type": "ACCREC", "LineItems": [{ "Type": "x" }] }] })), &["Invoice Acme", "Bill Acme for consulting", "Create the invoice"], &["Bill from Northwind", "Invoice from Northwind", "Enter the bill"]),
            (xero_as("update_quote", json!({ "Status": "DECLINED" })), &["Decline the quote", "Reject quote q-1"], &["Update the quote", "Accept the quote"]),
            (xero_as("update_invoice", json!({ "Invoices": [{ "Status": "AUTHORISED" }, { "Status": "authorized" }] })), &["Authorise the invoices", "Invoice Acme"], &["Update the invoices"]),
            (xero_as("update_payment", json!({ "PaymentID": "pay-1", "Invoice": { "Status": "AUTHORISED" } })), &["Update payment pay-1"], &["Authorise payment pay-1"]),
            (xero_as("update_timesheet", json!({ "Status": "SUBMITTED" })), &["Submit the timesheet"], &["Update the timesheet"]),
            (books("bills create --open"), &["Bill from Northwind", "Open the bill from Northwind", "Bill from Northwind for parts", "Enter the bill"], &["Decline the bill", "Dispute the bill", "Skip the Northwind bill", "Invoice Northwind", "Enter the bill as a draft", "Bill Acme for consulting", "Bill to Acme", "Prepare and enter the draft bill"]),
        ];
        let all: Vec<(Need, &str, &str, bool)> = cases
            .iter()
            .flat_map(|(need, yes, no)| {
                let yes = yes.iter().map(|action| (need.clone(), *action, "Acme", true));
                yes.chain(no.iter().chain(&["", "...", "Release", "The invoice", "Set it to draft"]).map(|action| (need.clone(), *action, "Acme", false)))
            })
            .collect();
        check(&all);
    }

    /// The target says to what, never what is done, and denies nothing.
    #[test]
    fn a_target_names_the_thing_and_never_what_is_done() {
        check(&[
            (xero("authorise_invoice"), "Authorise", "Invoice inv-9 for Acme", true),
            (xero("authorise_invoice"), "Authorise inv-9", "The Acme invoice", true),
            (xero("authorise_invoice"), "Authorise invoice inv-9", "Acme Holding", true),
            (xero("authorise_invoice"), "Authorise", "Acme", false),
            (xero("authorise_invoice"), "Authorise", "Invoice inv-9: do not pay", false),
            (xero("authorise_invoice"), "Authorise invoice inv-9", "Acme, do not pay", false),
            (xero("authorise_invoice"), "Authorise", "Rejected invoice inv-9", false),
            (xero("authorise_invoice"), "Authorise", "Hold on the invoice", false),
            (xero("authorise_invoice"), "Authorise", "Refund of invoice inv-9", false),
            (xero("authorise_invoice"), "Authorise for Acme a refund", "Invoice inv-9", false),
            (xero("authorise_invoice"), "Invoice inv-9", "Authorise it", true),
            (xero("authorise_invoice"), "Order 1042", "Authorise invoice inv-9", false),
            (xero("authorise_invoice"), "", "Authorise invoice inv-9", false),
            (xero("update_invoice"), "Update", "Invoice inv-9 to draft", false),
            (xero("create_payment"), "Pay", "Refund to Acme", false),
            (xero("create_payment"), "Pay", "Invoice inv-9", true),
            (xero("create_bank_transfer"), "Approve", "Transfer reversal tr_1", false),
            (xero("create_bank_transfer"), "Approve", "Reverse transfer tr_1", false),
            (xero("void_invoice"), "Void", "Invoice no. 12", true),
            (xero("void_invoice"), "Stop", "Voiding invoice inv-9", false),
            (xero("void_invoice"), "Update invoice inv-9", "Void invoice inv-9", false),
            (xero("update_contact"), "Update", "Contact c-77", true),
            (xero("update_contact"), "Update", "Blocked contact c-77", false),
            // Held to it where the action already says all.
            (xero("authorise_invoice"), "Authorise invoice inv-9", "Hold on invoice inv-9", false),
            (xero("authorise_invoice"), "Authorise invoice inv-9", "Rejected invoice inv-9", false),
            (xero("authorise_invoice"), "Authorise invoice inv-9", "Refund of invoice inv-9", false),
            (xero("authorise_invoice"), "Authorise invoice inv-9", "Acme, for a refund", false),
            (xero("authorise_invoice"), "Authorise invoice inv-9", "Payment pay-1", false),
            (xero("authorise_invoice"), "Run authorise_invoice", "Hold on the invoice", false),
            (xero("authorise_invoice"), "Run authorise_invoice", "Invoice inv-9 for Acme", true),
            (xero("authorise_invoice"), "Authorise invoice inv-9", "Acme, for the cancelled order", true),
            (xero("create_payment"), "Pay", "Hold on invoice inv-9", false),
            (xero("create_payment"), "Pay Acme", "Refund of invoice inv-9", false),
            (xero("create_payment"), "Pay Acme", "Blocked supplier Acme", false),
            (xero("create_payment"), "Pay Acme", "Acme for the rejected invoice inv-9", false),
            (xero("create_payment"), "Pay Acme", "Invoice inv-9", true),
            (xero("create_credit_note"), "Credit Acme", "Invoice inv-9", true),
            (xero("update_contact"), "Update contact", "Blocked contact c-77", false),
            (docusign("createEnvelope"), "Send the NDA", "Hold on the NDA", false),
            (docusign("createEnvelope"), "Send the NDA", "Voided NDA", false),
            (docusign("createEnvelope"), "Send the NDA", "The voided NDA", false),
            (docusign("createEnvelope"), "Send the NDA", "Reminder for Dana", false),
            (docusign("createEnvelope"), "Send the refund policy", "Refund policy for Dana to sign", true),
            (docusign("sendReminder"), "Remind Dana", "Envelope env-1", true),
            (docusign("triggerWorkflow"), "Start the refund workflow", "Envelope env-1", true),
            (docusign("triggerWorkflow"), "Start the workflow", "Hold on the workflow", false),
            // It says what is done to where the action names nothing else.
            (xero("update_contact"), "Update invoice inv-9", "Contact c-77, Acme", false),
            (xero("update_invoice"), "Update the contact", "Invoice inv-9", false),
            (xero("update_contact"), "Update the contact", "Invoice inv-9", false),
            (xero("void_invoice"), "Remove Dana", "Invoice inv-9", false),
            (xero("delete_contact"), "Delete the contact Dana Smith", "Dana Smith, c-77", true),
            (xero("delete_contact"), "Delete the contact Dana Smith", "c-77", false),
            (xero("void_invoice"), "Delete line-3", "Invoice inv-9", false),
            (xero("void_invoice"), "Delete inv-9", "Invoice inv-9", true),
            (xero("authorise_invoice"), "Authorise USD 49 for Acme", "Invoice inv-9", true),
            (docusign("voidEnvelope"), "Remove Dana", "Envelope env-1", false),
            (docusign("voidEnvelope"), "Cancel", "Envelope env-1", true),
            (docusign("voidEnvelope"), "Void the NDA", "Envelope env-1, to be voided", true),
            (docusign("voidEnvelope"), "Void the NDA", "Hold on envelope env-1", false),
            (docusign("updateEnvelopeRecipients"), "Add Sam", "Envelope env-1", true),
            (xero("create_payment"), "Pay Will Turner", "Will Turner", true),
            (xero("create_payment"), "Pay Will Turner", "Acme", false),
        ]);
    }

    /// A company named like a denial or an opposite is only a company.
    #[test]
    fn a_companys_name_says_nothing_of_what_is_done() {
        let names = [
            "No Frills Ltd", "Reverse Logistics Ltd", "Hold Fast Holdings Ltd", "Stop & Shop Inc", "Void Interactive LLC", "Block Party GmbH", "Acme Holding", "No Frills, Inc.", "Reverse Logistics, LLC", "Reverse Logistics, Ltd", "Stop & Shop, Inc.", "Acme Reverse Logistics Ltd", "Hold Fast Holding Ltd",
            "Acme Holding Ltd",
        ];
        for name in names {
            for (need, action, target) in [
                (xero("authorise_invoice"), format!("Authorise invoice inv-9 for {name}"), format!("inv-9, {name}")),
                (xero("authorise_invoice"), "Authorise invoice inv-9".to_owned(), name.to_owned()),
                (xero("authorise_invoice"), "Authorise".to_owned(), format!("Invoice inv-9, {name}")),
                (xero("authorise_invoice"), "Authorise".to_owned(), format!("{name} invoice inv-9")),
                (xero("create_invoice"), format!("Invoice {name} for consulting"), name.to_owned()),
                (xero("create_payment"), format!("Pay {name}"), format!("{name}, invoice inv-9")),
                (xero("create_payment"), format!("Make the payment to {name}"), name.to_owned()),
                (xero("void_invoice"), format!("Void invoice inv-9 from {name}"), name.to_owned()),
                (docusign("createEnvelope"), format!("Send the NDA to {name} for signature"), name.to_owned()),
                (books("bills create --open"), format!("Bill from {name}"), name.to_owned()),
            ] {
                assert_eq!(fits(&need, &action, &target), Ok(()), "{}: {action} / {target}", need.op);
                // It takes nothing from what is said beside it.
                for against in [format!("{action}, do not pay"), format!("Do not {action}"), format!("{action} on hold"), format!("Hold: {action}")] {
                    assert!(fits(&need, &against, &target).is_err(), "{}: {against}", need.op);
                }
                assert!(fits(&need, &action, &format!("{target}: do not pay")).is_err(), "{}: {target}", need.op);
            }
            // A fact shows it as well as the target.
            let need = xero("authorise_invoice");
            let action = format!("Authorise invoice inv-9 for {name}");
            assert_eq!(need.says.as_ref().unwrap().fits(&need.op, &action, "inv-9", &["Customer", name]), Ok(()), "{name}");
            // Shown nowhere else, one that denies or takes back may be an order.
            assert_eq!(fits(&need, &action, "inv-9").is_ok(), name.starts_with("Acme Holding"), "{name}");
            assert!(fits(&need, &action, &format!("inv-9, Big{name}")).is_err() || name.starts_with("Acme Holding"), "{name}");
        }
        for (need, action) in [
            (xero("create_payment"), "PAY NO SUPPLIERS LTD"),
            (xero("create_payment"), "Pay No Suppliers Ltd"),
            (xero("create_bank_transfer"), "Approve the transfer to Cancel Acme Ltd"),
            (xero("authorise_invoice"), "AUTHORISE INVOICE INV-9 TO CANCEL ORDER 12 LTD"),
            (xero("authorise_invoice"), "Authorise invoice inv-9 to Hold Pending Review Ltd"),
            (xero("authorise_invoice"), "Authorise invoice 12 to Reverse Acme Ltd"),
            (xero("create_payment"), "Approve the payment to Cancel Acme Ltd"),
            (xero("create_payment"), "Make the payment to Cancel Acme Ltd"),
        ] {
            assert!(fits(&need, action, "inv-9").is_err(), "{action}");
        }
        // What shows it is all of a fact, or of a part of the target.
        let need = xero("authorise_invoice");
        let says = need.says.as_ref().unwrap();
        let hold = "Authorise invoice inv-9 to Hold Pending Review Ltd";
        for (target, facts, shown) in [
            ("inv-9", &["Customer", "Hold Pending Review Ltd"][..], true),
            ("inv-9", &["Customer", " Hold Pending Review Ltd. "], true),
            ("inv-9, Hold Pending Review Ltd, December", &[], true),
            ("inv-9", &["Note", "please Hold Pending Review Ltd now"], false),
            ("inv-9", &["Note", "inv-9, Hold Pending Review Ltd"], false),
            ("inv-9 to Hold Pending Review Ltd", &[], false),
            ("inv-9, please Hold Pending Review Ltd", &[], false),
            ("inv-9, Hold Pending Review Ltd now", &[], false),
        ] {
            assert_eq!(says.fits(&need.op, hold, target, facts).is_ok(), shown, "{target:?} {facts:?}");
        }
        // In capitals it is no name, whoever is shown it.
        assert!(fits(&xero("create_payment"), "PAY NO SUPPLIERS LTD", "NO SUPPLIERS LTD").is_err());
        // No sentence passes for a name.
        for action in [
            "Authorise invoice inv-9, Do Not Pay Acme Ltd", "Authorise the invoice for No Payment To Acme Ltd", "Authorise no Invoices Ltd", "Authorise No Invoice For Acme Ltd", "Authorise invoice inv-9 for no frills ltd", "Authorise invoice inv-9 for No Ltd", "Authorise invoice inv-9 to Hold Ltd", "Authorise invoice inv-9 to Hold Group",
            "Authorise invoice inv-9 for Not Acme Ltd", "Authorise invoice inv-9. Hold Acme Ltd", "Authorise invoice inv-9 Reverse Acme Ltd", "Reverse Logistics Ltd invoice", "No Frills Ltd invoice", "Hold Acme Ltd",
        ] {
            assert!(fits(&xero("authorise_invoice"), action, "inv-9").is_err(), "{action}");
        }
        // One it cannot be sure of is told where to go.
        let refused = fits(&xero("authorise_invoice"), "Authorise invoice inv-9 for Stop Loss", "inv-9").unwrap_err();
        assert!(refused.contains("`facts`") && refused.contains("in full"), "{refused}");
        assert!(fits(&xero("authorise_invoice"), "Authorise invoice inv-9", "No Frills").unwrap_err().contains("in full"));
    }

    /// A company whose name holds a word for a thing is one in a target, where
    /// a legal suffix shows it; any other is told to go in `facts`.
    #[test]
    fn a_companys_name_with_a_thing_in_it_is_a_target() {
        let ops = [(xero("authorise_invoice"), "Authorise invoice inv-9"), (xero("create_invoice"), "Create the invoice"), (xero("update_invoice"), "Update invoice inv-9"), (xero("void_invoice"), "Void invoice inv-9"), (xero("update_contact"), "Update the contact"), (xero("create_quote"), "Create the quote")];
        for (need, action) in &ops {
            for name in ["Global Payments Inc", "Acme Credit Ltd", "Northwind Transfer Services LLC", "Acme Bank Transfer Ltd", "Acme Journal & Press, Inc.", "Smith Bill Holdings Ltd"] {
                for target in [name.to_owned(), format!("inv-9, {name}"), format!("inv-9 for {name}, December")] {
                    assert_eq!(fits(need, action, &target), Ok(()), "{}: {target}", need.op);
                    assert!(fits(need, action, &format!("{target}: do not pay")).is_err(), "{}: {target}", need.op);
                    assert!(fits(need, action, &format!("Hold on {target}")).is_err(), "{}: {target}", need.op);
                }
            }
            // It begins with one, denies, takes money back or has no suffix.
            for target in ["inv-9, Transfer Logistics Ltd", "Payment Acme Ltd", "Bank Transfer Ltd", "Acme Credit Union", "Acme Payments Group", "Global Payments", "global payments inc", "GLOBAL PAYMENTS INC", "Cancel Payments Ltd", "Acme Void Payment Ltd", "Acme Payment Hold Ltd", "Acme Refund Ltd", "Payment to Acme Ltd"] {
                let refused = fits(need, action, target).unwrap_err();
                assert!(refused.contains("`facts`"), "{}: {target}: {refused}", need.op);
            }
        }
        assert!(fits(&xero("update_contact"), "Update the contact", "Bill Smith").unwrap_err().contains("`facts`"));
        // As a name it is not the thing: the action still has to name that.
        assert!(fits(&xero("create_payment"), "Approve", "Global Payments Inc").is_err());
        assert_eq!(fits(&xero("create_payment"), "Approve", "Payment pay-1, Global Payments Inc"), Ok(()));
    }

    /// In an action it is one where the target or a fact shows the very same.
    #[test]
    fn a_companys_name_with_a_thing_in_it_is_one_in_an_action_too() {
        // The last two say what is done before the name, or pay a payment, whatever it reads as.
        let ops = [(xero("create_invoice"), "Invoice {} for consulting", false), (xero("authorise_invoice"), "Invoice {}", false), (books("invoices create --deliver"), "Bill {} for consulting", false), (xero("create_payment"), "Pay {}", true), (books("bills create --open"), "Bill from {}", true)];
        let said = |need: &Need, action: &str, target: &str, facts: &[&str]| need.says.as_ref().unwrap().fits(&need.op, action, target, facts);
        for (need, action, either) in &ops {
            for name in ["Global Payments Inc", "Northwind Transfer Services LLC", "Acme Journal & Press, Inc.", "Acme Payout Holdings Ltd"] {
                let action = action.replace("{}", name);
                let bare = name.trim_end_matches('.');
                for (target, facts, shown) in [
                    (name.to_owned(), vec![], true),
                    (format!("inv-9, {name}"), vec![], true),
                    ("inv-9".to_owned(), vec!["Customer", name], true),
                    ("inv-9".to_owned(), vec!["Customer", bare], true),
                    ("inv-9".to_owned(), vec![], false),
                    ("inv-9".to_owned(), vec!["Note", "please pay Global Payments Inc now"], false),
                    ("inv-9, Big Global Payments Inc".to_owned(), vec![], false),
                ] {
                    let got = said(need, &action, &target, &facts);
                    assert!(got.is_ok() == shown || (*either && got.is_ok()), "{}: {action} / {target} / {facts:?}: {got:?}", need.op);
                }
                assert!(said(need, &format!("{action}, do not pay"), name, &[]).is_err(), "{}: {action}", need.op);
                assert!(said(need, &format!("{action} on hold"), name, &[]).is_err(), "{}: {action}", need.op);
            }
        }
        // One it cannot be sure of is told where to go, and one that begins with
        // such a word, gives money back, denies or is all in capitals is none.
        let invoice = xero("create_invoice");
        assert!(said(&invoice, "Invoice Global Payments Inc for consulting", "inv-9", &[]).unwrap_err().contains("`facts`"));
        for name in ["Payments Global Inc", "Transfer Logistics Ltd", "Global Refunds Inc", "Hold Payments Inc", "Global Payments Hold Inc", "Reverse Payments Ltd", "Bank Transfer Ltd", "GLOBAL PAYMENTS INC", "global payments inc", "Global Payments", "Global Payments Group"] {
            for action in [format!("Invoice {name}"), format!("Invoice {name} for consulting")] {
                let refused = said(&invoice, &action, name, &[name]).unwrap_err();
                assert!(refused.contains("`facts`"), "{action}: {refused}");
            }
        }
        assert!(said(&invoice, "INVOICE GLOBAL PAYMENTS INC", "GLOBAL PAYMENTS INC", &["GLOBAL PAYMENTS INC"]).is_err());
        assert_eq!(said(&invoice, "Create the invoice", "inv-9", &["Transfer Logistics Ltd"]), Ok(()));
    }

    /// How the operation's own thing went makes a statement of what says which
    /// one it is; how another did, or what it is like, does not.
    #[test]
    fn a_thing_told_by_how_it_went_is_a_statement() {
        let pay = || xero("create_payment");
        let authorise = || xero("authorise_invoice");
        for (need, action) in [
            (pay(), "Record the payment that was returned"),
            (pay(), "Record the payment that has been returned"),
            (pay(), "Record the payment that has since been returned"),
            (pay(), "Record the payment which the bank returned"),
            (pay(), "Record the payment that they returned"),
            (pay(), "Record the payment that, as agreed, was returned"),
            (pay(), "Record the payment that was made and returned"),
            (pay(), "Record the payment that Acme made but lost"),
            (pay(), "Record payment pay-9 that was returned"),
            (pay(), "Record the payment of USD 49.00 that was returned"),
            (pay(), "Record payment number 12 that lapsed"),
            (pay(), "Record the payments that all returned"),
            (pay(), "Record the payment that lapsed"),
            (pay(), "Record the payment that went unpaid"),
            (pay(), "Record the payment that came back"),
            (pay(), "Record the payment that went missing"),
            (pay(), "Record the payment that came right back"),
            (pay(), "Record the payment that went straight back"),
            (pay(), "Record the payment that went sadly missing"),
            (pay(), "Record the payment that went very wrong"),
            (pay(), "Record the payment that came in and went right back"),
            (pay(), "Record the payment that arrived on Monday and came back"),
            (pay(), "Record the payment that came in, as agreed, but bad"),
            (pay(), "Record the payment that went to the wrong account"),
            (authorise(), "Approve the invoice that came straight back"),
            (pay(), "Record the payment that has come back"),
            (pay(), "Record the payment that has gone missing"),
            (pay(), "Record the payment that has come right back"),
            (pay(), "Record the payment that has gone very wrong"),
            (pay(), "Record the payment that has since gone missing"),
            (pay(), "Record the payment that has in fact gone missing"),
            (pay(), "Record the payment that had gone to the wrong account"),
            (pay(), "Record the payment gone missing"),
            (pay(), "Record the payment that went from Acme right back"),
            (pay(), "Record the payment that went from Acme straight back to us"),
            (pay(), "Record the payment that came in for Acme and went missing"),
            (pay(), "Record the payment that came in for Acme and straight back"),
            (pay(), "Record the payment that cleared for the wrong amount"),
            (pay(), "Record the payment that went to bad debt"),
            (pay(), "Record the payment that came in for Acme then right back"),
            (pay(), "Record the payment that came in for Acme then back"),
            (pay(), "Record the payment that came in for Acme right back"),
            (pay(), "Record the payment that came in for Acme right back to us"),
            (pay(), "Record the payment that came in for Acme straight back again"),
            (pay(), "Record the payment that went for Acme sadly missing"),
            (pay(), "Record the payment that went for Acme very wrong"),
            (pay(), "Record the payment that went for Acme very bad"),
            (pay(), "Record the payment that went wrong"),
            // What is wrong is the payment's, not some goods'.
            (pay(), "Record the payment that cleared for the wrong account"),
            (pay(), "Record the payment that cleared for wrong amount"),
            (pay(), "Record the payment that cleared for wrong payee"),
            (pay(), "Record the payment that cleared for wrong bank"),
            (pay(), "Record the payment that cleared for the wrong invoice"),
            (pay(), "Record the payment that cleared for wrong-amount parts"),
            (pay(), "Record the payment that cleared for wrong-account parts"),
            (pay(), "Record the payment that cleared for wrong-size"),
            (pay(), "Record the payment that cleared for wrong-size today"),
            (pay(), "Record the payment that cleared for wrong-size 49"),
            (pay(), "Record the payment that cleared for a wrong-size payment"),
            (pay(), "Record the payment that cleared for wrong-size account"),
            (pay(), "Record the payment that cleared for wrong-size bank details"),
            (pay(), "Record the payment that cleared for wrong-size parts, wrong account"),
            (pay(), "Record the payment that cleared for wrong-size parts right back"),
            // One is joined to what goods are like, and goods alone come after.
            (pay(), "Record the payment that came in for the wrong model agency"),
            (pay(), "Record the payment that came in for the wrong fit-out contractor"),
            (pay(), "Record the payment that came in for the wrong style studio"),
            (pay(), "Record the payment that came in for wrong size parts"),
            (pay(), "Record the payment that came in for wrong - size parts"),
            (pay(), "Record the payment that came in for wrong-model merchant"),
            (pay(), "Record the payment that came in for wrong-size value"),
            (pay(), "Record the payment that came in for wrong size Northwind"),
            (pay(), "Record the payment that came in for wrong-size Northwind"),
            (pay(), "Record the payment that came in for wrong-size northwind"),
            (pay(), "Record the payment that came in for wrong-size landlord"),
            (pay(), "Record the payment that came in for wrong-size employee"),
            (pay(), "Record the payment that came in for wrong-size USD"),
            (pay(), "Record the payment that came in for wrong-size unit price"),
            (pay(), "Record the payment that came in for wrong-size wire"),
            (pay(), "Record the payment that came in for wrong-size parts agency"),
            (pay(), "Record the payment that came in for wrong-size parts northwind"),
            (pay(), "Record the payment that came in for wrong-size-parts"),
            (pay(), "Record the payment that came in for wrong-size, parts"),
            (pay(), "Record the payment that came in for wrong-size parts from Northwind"),
            (pay(), "Record the payment that came in for wrong-size parts from the landlord"),
            (pay(), "Record the payment that came in for wrong-size parts of USD 49"),
            (pay(), "Run create_payment for the payment that came in for wrong-size landlord"),
            (pay(), "Record the payment that went to wrong-size parts"),
            (pay(), "Record the payment that went wrong-size parts"),
            (pay(), "Record the payment that arrived and was returned"),
            (pay(), "Record the payment that cleared but was disputed"),
            // It says that it did, or how it stands.
            (pay(), "Record the payment cleared"),
            (pay(), "Record that payment cleared"),
            (pay(), "Record the payment that arrived is late"),
            (pay(), "Record the payment that Acme made cleared"),
            (pay(), "Record the payment that we approved cleared"),
            (pay(), "Make the payment that was disputed"),
            (pay(), "Payment that was returned"),
            (authorise(), "Authorise the invoice that was disputed"),
            (authorise(), "Approve invoice inv-9, which was returned"),
            (authorise(), "Run authorise_invoice for the invoice that was returned"),
            (xero("create_credit_note"), "Issue the credit note that was returned"),
            (xero("update_contact"), "Update the contact who was lost"),
            (docusign("voidEnvelope"), "Void the envelope that was lost"),
        ] {
            let target = if need.op.contains("nvelope") { "env-1" } else { "Acme" };
            let refused = fits(&need, action, target).err().unwrap_or_default();
            assert!(refused.contains("how something stands"), "{}: {action}: {refused}", need.op);
        }
        for (need, action) in [
            (authorise(), "Authorise the invoice that was agreed"),
            (authorise(), "Authorise invoice inv-9 that was agreed"),
            (authorise(), "Authorise the invoice that covers the lost parcel"),
            (authorise(), "Authorise the invoice for the parcel that was lost"),
            (pay(), "Pay Acme for the parcel that was lost"),
            (pay(), "Pay Acme for parcel 9 that was lost"),
            (pay(), "Record the payment for the parcel that was returned"),
            (pay(), "Record the payment that Acme made because the parcel was lost"),
            (pay(), "Record the payment that Acme made on 3 May"),
            (pay(), "Record the payment that cleared"),
            (pay(), "Record the payments that all cleared"),
            (pay(), "Record the payment that has cleared"),
            (pay(), "Record the payment that was made and cleared"),
            (pay(), "Record the payment that went through"),
            (pay(), "Record the payment that succeeded"),
            (pay(), "Pay the invoice that arrived today"),
            (authorise(), "Approve the invoice that arrived today"),
            (authorise(), "Approve the invoice that came in today"),
            (authorise(), "Approve the invoice that came in for the missing parcel"),
            (authorise(), "Approve the invoice that came in because the parcel went missing"),
            (pay(), "Record the payment that came in from the back office"),
            (pay(), "Record the payment that came in from back office"),
            (pay(), "Record the payment that cleared for missing parcels"),
            (pay(), "Record the payment that has cleared for missing parcels"),
            (pay(), "Record the payment that has come in"),
            (pay(), "Record the payment that has gone through"),
            (pay(), "Record the payment that has come in for missing parcels"),
            (pay(), "Pay Acme for the parcel that has gone missing"),
            (pay(), "Pay Acme for parcels gone missing"),
            (authorise(), "Approve the invoice that came in for missing parcels"),
            (authorise(), "Approve the invoice that came in for lost and missing parcels"),
            (authorise(), "Approve the invoice that came in for parcels gone missing"),
            (authorise(), "Approve the invoice that arrived for bad-debt recovery"),
            (authorise(), "Approve the invoice that came in for back rent"),
            (authorise(), "Approve the invoice that arrived for wrong-size parts"),
            (authorise(), "Approve the invoice that arrived for the wrong-colour chairs"),
            (pay(), "Record the payment that cleared for wrong-size parts"),
            (pay(), "Record the payment that came in for wrong-size parts on Monday"),
            (pay(), "Record the payment that came in for wrong-size table sets and boxes"),
            (pay(), "Record the payment that came in for wrong-voltage equipment today"),
            (pay(), "Run create_payment for the payment that came in for wrong-size parts"),
            (pay(), "Record the payment that came in for very bad debt"),
            (pay(), "Record the payment that came in for sadly missing parcels"),
            (xero("create_manual_journal"), "Post the journal that arrived for bad-debt write-off"),
            (xero_as("update_manual_journal", json!({ "ManualJournalID": "mj-1", "Status": "POSTED" })), "Post the journal that arrived for bad-debt write-off"),
            (authorise(), "Approve invoice inv-9, which arrived today"),
        ] {
            assert_eq!(fits(&need, action, "Acme"), Ok(()), "{}: {action}", need.op);
        }
    }

    /// What is written off is not authorised, paid or changed.
    #[test]
    fn a_write_off_is_no_part_of_what_calls_nothing_off() {
        for need in [xero("authorise_invoice"), xero("create_invoice"), xero("update_invoice"), xero("create_payment"), xero("update_contact"), books("invoices create --deliver")] {
            let ways = [("Approve", "invoice"), ("Create", "invoice"), ("Update", "invoice"), ("Make", "payment"), ("Update", "contact"), ("Issue", "invoice")];
            for (verb, thing) in ways {
                for action in [format!("{verb} the {thing} write-off"), format!("{verb} writing off the {thing}"), format!("{verb} the {thing} to write it off"), format!("{verb} the {thing}, written off"), format!("{verb} the {thing} writeoff"), format!("{verb} the write off of the {thing}")] {
                    assert!(fits(&need, &action, "Acme").is_err(), "{}: {action}", need.op);
                }
            }
        }
        let authorise = xero("authorise_invoice");
        for (action, target) in [("Approve the invoice write-off", "inv-9"), ("Authorise invoice inv-9", "Write-off of invoice inv-9"), ("Run authorise_invoice, writing it off", "inv-9")] {
            assert!(fits(&authorise, action, target).unwrap_err().contains("writing something off"), "{action} / {target}");
        }
        for (need, action) in [
            (xero("authorise_invoice"), "Authorise the invoice for 10% off"),
            (xero("authorise_invoice"), "Authorise the invoice for writing the guide"),
            (xero("void_invoice"), "Void the invoice for a write-off"),
            (docusign("createEnvelope"), "Send the write-off agreement for signature"),
            (docusign("triggerWorkflow"), "Start the write-off workflow"),
        ] {
            assert_eq!(fits(&need, action, "Acme"), Ok(()), "{}: {action}", need.op);
        }
    }

    /// The books write a thing off by a journal or a credit note, which is
    /// what those approve; writing off that journal or note itself is not.
    #[test]
    fn a_journal_or_a_credit_note_may_write_a_thing_off() {
        let (journal, note) = (|| xero("create_manual_journal"), || xero("create_credit_note"));
        // One that is there already, put live.
        let live = || xero_as("update_credit_note", json!({ "CreditNoteID": "cn-1", "Status": "AUTHORISED" }));
        let posted = || xero_as("update_manual_journal", json!({ "ManualJournalID": "mj-1", "Status": "POSTED" }));
        for (need, action, target) in [
            (books("journals publish 42"), "Publish the write-off journal", "Journal 42"),
            (books("journals create --publish"), "Post the bad-debt write-off journal", "Acme"),
            (journal(), "Post the bad-debt write-off journal", "Acme"),
            (journal(), "Post the journal to write off invoice inv-9", "Acme"),
            (journal(), "Post the writeoff journal", "Write-off of invoice inv-9"),
            (journal(), "Run create_manual_journal for the write-off", "Acme"),
            (note(), "Create the credit note to write off invoice inv-9", "Acme"),
            (note(), "Issue the write-off credit note", "Invoice inv-9"),
            (xero("update_credit_note"), "Update the write-off credit note", "cn-1"),
            (note(), "Create the credit note for the written-off invoice", "Acme"),
            (note(), "Create the credit note for a write-off", "Invoice inv-9, to be written off"),
            (note(), "Create the credit note and write off invoice inv-9", "Acme"),
            (live(), "Approve the credit note to write off invoice inv-9", "cn-1"),
            (live(), "Approve the write-off credit note cn-1", "Acme"),
            (live(), "Approve credit note cn-1 for invoice inv-9, written off", "Acme"),
            (posted(), "Post the write-off journal mj-1", "Acme"),
            (posted(), "Post journal mj-1 to write off invoice inv-9", "Acme"),
            (posted(), "Post the bad-debt write-off journal", "mj-1"),
            (posted(), "Post the write-off journal: mj-1", "Acme"),
            (posted(), "Post journal mj-1 for the bad-debt write-off", "Acme"),
            (posted(), "Post the journal", "mj-1, write-off of invoice inv-9"),
            (live(), "Approve credit note cn-1 for the write-off of invoice inv-9", "Acme"),
            (live(), "Approve credit note cn-1, a write-off for invoice inv-9", "Acme"),
            (live(), "Approve the credit note", "Write off invoice inv-9"),
            // What the books hold is written off by a journal that is there too.
            (posted(), "Post journal mj-1 to write off obsolete inventory", "Acme"),
            (posted(), "Post the journal", "mj-1, inventory write-off"),
            (posted(), "Post journal mj-1 to write off old stock", "Acme"),
            (posted(), "Post journal mj-1 to write off the fixed assets", "Acme"),
            (posted(), "Post journal mj-1 to write off old equipment", "Acme"),
            (posted(), "Post journal mj-1 to write off the staff loans", "Acme"),
            (posted(), "Post journal mj-1 for the inventories write-off", "Acme"),
            (posted(), "Post journal mj-1 to write off Acme's debt", "Acme"),
            (posted(), "Post journal mj-1 to write off Acme\u{2019}s\u{a0}debt", "Acme"),
            (live(), "Approve credit note cn-1 for the stock write-off", "Acme"),
        ] {
            assert_eq!(fits(&need, action, target), Ok(()), "{}: {action} / {target}", need.op);
        }
        for (need, action, target) in [
            (journal(), "Approve the write-off of the journal", "Acme"),
            (note(), "Approve writing off the credit note", "Acme"),
            (note(), "Create the credit note", "Write-off of the credit note"),
            (live(), "Approve writing off credit note cn-1", "Acme"),
            (live(), "Approve writing the credit note off", "cn-1"),
            (live(), "Approve the credit note write-off", "cn-1"),
            (live(), "Approve the credit note writeoff", "cn-1"),
            (live(), "Approve credit note cn-1 and write it off", "Acme"),
            (live(), "Approve credit note cn-1 and write off", "Acme"),
            (live(), "Approve credit note cn-1 and write off its balance", "Acme"),
            (live(), "Approve the credit note", "Credit note cn-1, to be written off"),
            (live(), "Approve the credit note", "cn-1, to be written off"),
            (live(), "Approve credit note cn-1 as written off", "Acme"),
            (live(), "Approve credit note cn-1 for write-off", "Acme"),
            (live(), "Approve the credit note's write-off", "cn-1"),
            (live(), "Approve the credit note balance write-off", "cn-1"),
            (live(), "Approve the written-off credit note", "cn-1"),
            (live(), "Approve writing off Acme's credit note", "cn-1"),
            (live(), "Approve the credit notes and write them off", "cn-1"),
            (live(), "Approve a write-off: credit note cn-1", "Acme"),
            (live(), "Approve a write-off - credit note cn-1", "Acme"),
            (live(), "Approve a write-off (credit note cn-1)", "Acme"),
            (live(), "Approve a write-off for credit note cn-1", "Acme"),
            (live(), "Approve a write-off for the invoice credit note cn-1", "Acme"),
            (live(), "Approve credit note cn-1 for Acme write-off", "Acme"),
            (live(), "Approve credit note cn-1 for a write-off", "Acme"),
            (live(), "Approve the credit note", "Write off cn-1"),
            (live(), "Approve the credit note", "Write off credit note cn-1"),
            (live(), "Approve the credit note", "cn-1, write off credit note"),
            (live(), "Approve the credit note", "cn-1 write-off"),
            (live(), "Approve the credit note", "Invoice inv-9, cn-1 write-off"),
            (live(), "Approve the credit note", "Invoice inv-9, cn-1, to be written off"),
            (posted(), "Post a write-off: journal mj-1", "Acme"),
            // Only what is known to join two words does.
            (live(), "Approve a write-off \"credit note cn-1\"", "Acme"),
            (live(), "Approve a write-off \u{201c}credit note cn-1\u{201d}", "Acme"),
            (live(), "Approve a write-off 'credit note cn-1'", "Acme"),
            (live(), "Approve a write-off \u{2018}credit note cn-1\u{2019}", "Acme"),
            (live(), "Approve a write-off \u{2192} credit note cn-1", "Acme"),
            (live(), "Approve a write-off # credit note cn-1", "Acme"),
            (live(), "Approve a write-off \u{2022} credit note cn-1", "Acme"),
            (live(), "Approve a write-off `credit note cn-1`", "Acme"),
            (live(), "Approve a write-off & credit note cn-1", "Acme"),
            (live(), "Approve a write-off -- credit note cn-1", "Acme"),
            (live(), "Approve a write-off\u{2028}credit note cn-1", "Acme"),
            (live(), "Approve a write-off\ncredit note cn-1", "Acme"),
            // What is there already is still not written off itself.
            (posted(), "Post journal mj-1 and write off the inventory journal", "Acme"),
            (posted(), "Post the write-off of the asset journal", "mj-1"),
            (posted(), "Post writing off the stock of journal mj-1", "Acme"),
            (live(), "Approve writing off the loan credit note", "cn-1"),
            (live(), "Approve writing off the debt of credit note cn-1", "Acme"),
            (posted(), "Post the journal", "mj-1 write-off"),
            (posted(), "Post journal mj-1 write-off", "Acme"),
            (posted(), "Post the journal and write it off", "mj-1"),
            (note(), "Approve writing the credit note off", "cn-1"),
            (note(), "Approve writing off credit note cn-1", "Acme"),
            (note(), "Approve the credit note write-off", "cn-1"),
            (journal(), "Approve writing the journal off", "j-1"),
            (journal(), "Approve writing off journal j-1", "Acme"),
            (journal(), "Approve the journal write-off", "j-1"),
            (journal(), "Write off the invoice", "Acme"),
            (journal(), "Reverse the write-off journal", "Acme"),
            (journal(), "Hold the write-off journal", "Acme"),
            (xero("authorise_invoice"), "Approve the invoice write-off", "inv-9"),
            (xero("authorise_invoice"), "Write off the invoice", "inv-9"),
            (xero("create_payment"), "Pay the write-off invoice", "inv-9"),
        ] {
            assert!(fits(&need, action, target).is_err(), "{}: {action} / {target}", need.op);
        }
    }

    /// The gap before each word: joined by space in a line, or by one hyphen or
    /// one apostrophe inside a word, and by nothing else.
    #[test]
    fn only_a_known_joiner_joins_two_words() {
        use super::Gap::{self, Break, Hyphen, Space};
        use super::gaps;
        for (text, gap) in [
            ("a b", Space), ("a \t b", Space), ("a\u{a0}b", Space), ("a'b", Space), ("a\u{2019}b", Space),
            ("a-b", Hyphen), ("a\u{2010}b", Hyphen), ("a\u{2011}b", Hyphen), ("a\u{2013}b", Hyphen),
            ("a - b", Break), ("a- b", Break), ("a--b", Break), ("a 'b", Break), ("a' b", Break), ("a''b", Break), ("a\nb", Break), ("a \r\n b", Break), ("a\u{85}b", Break), ("a\u{2029}b", Break),
            ("a, b", Break), ("a \"b", Break), ("a `b", Break), ("a \u{2192} b", Break), ("a #b", Break), ("a \u{2022} b", Break), ("a & b", Break), ("a_b", Break), ("a\u{200b}b", Break), ("a \u{1f600} b", Break),
        ] {
            assert_eq!(gaps(text), [Break, gap], "{text:?}");
        }
        assert_eq!(gaps(" a"), [Break]);
        assert_eq!(gaps("--"), Vec::<Gap>::new());
    }

    /// What a refusal says to write fits, for every operation it is said of.
    #[test]
    fn a_refusal_says_words_that_fit() {
        for need in [docusign("createEnvelope"), docusign("sendReminder"), docusign("updateEnvelopeRecipients"), docusign("voidEnvelope"), docusign("triggerWorkflow"), xero("create_invoice"), xero("update_quote"), xero("authorise_invoice"), xero("create_payment"), xero("void_invoice"), xero("update_contact"), xero("confirm_payment"), books("journals publish 1"), books("bills create --open")] {
            let says = need.says.as_ref().unwrap();
            let ways = says.ways(&need.op);
            assert!(ways.starts_with('`'), "{ways}");
            let thing = says.things.first().map(|t| (*t).to_owned()).or_else(|| says.nouns.first().cloned()).unwrap_or_else(|| "NDA".into());
            for verb in &says.verbs {
                assert_eq!(fits(&need, &format!("{verb} the {thing}"), "Acme"), Ok(()), "{}: {verb} the {thing}", need.op);
            }
        }
    }

    /// A tool whose name has no word in it is held, and no approval fits it.
    #[test]
    fn a_tool_with_no_name_fits_nothing() {
        assert!(!super::hosted::form_of("pay", "") && !super::hosted::form_of("", ""));
        for tool in ["", "___", "\u{4ed8}\u{6b3e}"] {
            for need in [docusign(tool), xero(tool)] {
                for action in ["", "Run", "Run ___", "Pay Acme", "Send the NDA"] {
                    assert!(fits(&need, action, "Acme").is_err(), "{tool:?}: {action}");
                }
            }
        }
    }

    /// A call that gives more than one status, or one Pill has no words for, is
    /// one no approval says, and it says so rather than ask for a yes.
    #[test]
    fn a_call_of_two_statuses_is_no_approvals() {
        let never = |gate: Gate| need(gate).refused.unwrap_or_default();
        for (tool, args, why) in [
            ("update_invoice", json!({ "Invoices": [{ "Status": "VOIDED" }, { "Status": "AUTHORISED" }] }), "one call per status"),
            ("update_invoice", json!({ "Invoices": [{ "Status": "AUTHORISED" }, { "Status": "SUBMITTED" }] }), "one call per status"),
            ("create_invoice", json!({ "Status": "AUTHORISED", "Total": 49, "x": { "Status": "VOIDED" } }), "one call per status"),
            ("void_invoice", json!({ "InvoiceID": "inv-1", "Status": "AUTHORISED" }), "one call per status"),
            ("update_quote", json!({ "Status": "INVOICED" }), "`INVOICED`"),
            ("update_purchase_order", json!({ "Status": "BILLED" }), "`BILLED`"),
            ("update_invoice", json!({ "Status": 7 }), "(not text)"),
            ("create_quote", json!({ "Status": "DECLINED" }), "not what its tool does"),
            ("email_invoice", json!({ "Status": "AUTHORISED" }), "not what its tool does"),
            ("create_invoice", json!({ "Invoices": [{ "Type": "ACCPAY" }, { "Type": "ACCREC" }] }), "one call per `Type`"),
        ] {
            let said = never(classify_xero(tool, &args));
            assert!(said.contains(why), "{tool} {args}: {said}");
        }
        for (tool, args) in [
            ("updateEnvelope", json!({ "envelopeId": "env-1", "status": "sent", "x": { "status": "voided" } })),
            ("updateEnvelope", json!({ "envelopeId": "env-1", "status": "voided", "envelope": { "status": "sent" } })),
            ("voidEnvelope", json!({ "envelopeId": "env-1", "status": "sent" })),
            ("createEnvelope", json!({ "status": "sent", "x": { "status": "voided" } })),
        ] {
            assert!(never(classify_docusign(tool, &args)).contains("one call per status"), "{tool} {args}");
        }
        // `items` may be what the tool calls its own records.
        for (status, says) in [("VOIDED", "Void invoice inv-1"), ("AUTHORISED", "Authorise invoice inv-1")] {
            let need = xero_as("update_invoice", json!({ "items": [{ "InvoiceID": "inv-1", "Status": status }] }));
            assert!(fits(&need, "Update invoice inv-1", "inv-1").is_err(), "{status}");
            assert_eq!(fits(&need, says, "inv-1"), Ok(()), "{status}");
        }
        assert!(never(classify_xero("update_invoice", &json!({ "Status": "AUTHORISED", "items": [{ "Status": "VOIDED" }] }))).contains("one call per status"));
        // One status, however often it is given, is said.
        assert_eq!(need(classify_xero("update_invoice", &json!({ "Invoices": [{ "Status": "VOIDED" }, { "Status": "DELETED" }] }))).refused, None);
    }
}
