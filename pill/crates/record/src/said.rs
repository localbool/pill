//! Checking that a member said the words a rule rests on.
//!
//! A rule from an agent must name the member's message, and the words must
//! be in it. Messages live in transcripts, which the record does not hold,
//! so the caller supplies the lookup through [`Transcripts`].

use std::borrow::Cow;

use pill_proto::attach::{message_words, CONTEXT_MARK};
use pill_proto::{MemberId, Millis, ThreadId};

/// One message a member sent to a thread, as its transcript has it.
#[derive(Clone, Debug, PartialEq)]
pub struct Said {
    pub member: MemberId,
    pub text: String,
    /// When its transcript kept it, where the transcript says (the node's
    /// clock). Only the fallback for a decision with no `source_seq` (one
    /// recorded before decisions kept their place in the transcript): an
    /// edit tells the others apart by their place, never by this.
    pub at: Option<Millis>,
}

pub trait Transcripts {
    /// The message at `seq` in a thread's transcript, if a member sent it.
    fn message(&self, thread: &ThreadId, seq: u64) -> Option<Said>;
    /// Whether a `changes` entry in a thread's transcript offers `point` to
    /// restore to.
    fn restore_point(&self, _thread: &ThreadId, _point: &str) -> bool {
        false
    }
}

/// Knows no messages, so every rule that rests on one is refused.
#[derive(Clone, Copy, Debug, Default)]
pub struct NoTranscripts;

impl Transcripts for NoTranscripts {
    fn message(&self, _thread: &ThreadId, _seq: u64) -> Option<Said> {
        None
    }
}

/// Whether `words` are in `text`, once case and spacing are set aside.
pub(crate) fn within(words: &str, text: &str) -> bool {
    let norm = |t: &str| {
        t.split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .to_lowercase()
    };
    let words = norm(words);
    !words.is_empty() && norm(text).contains(&words)
}

/// The head of a brief the app sends under a member's words to Hive
/// (`client/app/src/thread/brief.ts`).
const BRIEF_HEAD: &str = "Brief: ";

/// The head of what the hub tells a worker of the standing approvals on its
/// item, each on a line of its own under it ([`approvals_note`]).
const APPROVALS_HEAD: &str = "Approved by a standing approval of the member's (its gated action may go ahead without an ask; any words quoted are theirs, and the terms to keep to):";

/// How each approval's line begins, under [`APPROVALS_HEAD`].
const APPROVAL_LINE: &str = "\n- `";

/// What a worker is told of the standing approvals in `lines`, each
/// beginning "- `<rule>`" and on one line; None with none.
pub(crate) fn approvals_note(lines: &[String]) -> Option<String> {
    (!lines.is_empty()).then(|| format!("{APPROVALS_HEAD}\n{}", lines.join("\n")))
}

/// `text`, someone's message, with the hub's `note` ([`approvals_note`])
/// after its words. `attached`: it ends with the block the hub rendered of
/// what it carries, which stays last, where it is read. `by_member`: the
/// note goes after [`CONTEXT_MARK`], as a brief's context does, so what
/// draws, names or remembers the member's words never takes it for theirs.
pub(crate) fn with_approvals(text: &str, note: &str, attached: bool, by_member: bool) -> String {
    let (words, block) = text.split_at(if attached { message_words(text).len() } else { text.len() });
    let mark = if by_member { format!("\n\n{CONTEXT_MARK}\n") } else { "\n\n".to_owned() };
    match (words.is_empty(), by_member) {
        (false, _) => format!("{words}{mark}{note}{block}"),
        (true, true) => format!("{mark}{note}\n\n{block}"),
        (true, false) => format!("{note}\n\n{block}"),
    }
}

/// `text` as it was before [`with_approvals`], if the hub added a note to
/// it: the last one, a paragraph of its own.
pub(crate) fn without_approvals(text: &str) -> Cow<'_, str> {
    let marked = format!("\n\n{CONTEXT_MARK}\n");
    for (at, _) in text.rmatch_indices(APPROVALS_HEAD) {
        let before = &text[..at];
        let words = before.strip_suffix(marked.as_str()).or_else(|| before.strip_suffix("\n\n"));
        let Some(words) = words.or(before.is_empty().then_some("")) else {
            continue;
        };
        let noted = &text[at + APPROVALS_HEAD.len()..];
        let mut rest = noted;
        while let Some(line) = rest.strip_prefix(APPROVAL_LINE) {
            rest = line.find('\n').map_or("", |end| &line[end..]);
        }
        if rest.len() == noted.len() {
            continue;
        }
        return match (words.is_empty(), rest.is_empty()) {
            (_, true) => Cow::Borrowed(words),
            (true, false) => Cow::Borrowed(rest.strip_prefix("\n\n").unwrap_or(rest)),
            (false, false) => Cow::Owned(format!("{words}{rest}")),
        };
    }
    Cow::Borrowed(text)
}

/// A message's own words: the member's, without the standing approvals the
/// hub added to it ([`with_approvals`]), nor the brief the app put
/// under them (what Hive is asked to do, and what the thing is now). Both
/// are Pill's words, so a rule never rests on them. Every such note goes,
/// one pasted in too.
pub(crate) fn own_words(text: &str) -> Cow<'_, str> {
    let mut words = Cow::Borrowed(text);
    loop {
        let without = without_approvals(&words);
        if without.len() == words.len() {
            break;
        }
        words = Cow::Owned(without.into_owned());
    }
    if words.starts_with(BRIEF_HEAD) {
        return Cow::Borrowed("");
    }
    match words.rfind(&format!("\n\n{BRIEF_HEAD}")) {
        Some(at) => Cow::Owned(words[..at].to_owned()),
        None => words,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_brief_under_the_words_is_not_the_members() {
        let sent = "Make it shorter.\n\nBrief: Refine rule\nRefine this project's rule.\nNow:\n- Rule: Never send on a Friday";
        assert_eq!(own_words(sent), "Make it shorter.");
        assert!(!within("Never send on a Friday", &own_words(sent)));
        assert!(within("make it shorter", &own_words(sent)));
        assert_eq!(own_words("Brief: New rule\nTurn it into a rule."), "");
        assert_eq!(own_words("No brief here.\nBrief: is only a word"), "No brief here.\nBrief: is only a word");
    }

    /// The hub's note goes after the words and before what the message
    /// carries; taken off again, the message is as it was sent, and a
    /// member's rule rests on his words and never on the note.
    #[test]
    fn a_note_of_standing_approvals_is_never_the_members_words() {
        let note = approvals_note(&["- `rul_1`, for every action behind the `deploy` gate: \u{201c}Deploys need no ask\u{201d}".into(), "- `rul_2`, for every action behind the `spends` gate".into()]).unwrap();
        assert_eq!(approvals_note(&[]), None);
        let block = "Attached:\n- The file \u{201c}a.txt\u{201d}, goes with this message.\n\n```pill-attached\n{\"v\":1}\n```";
        let listed = format!("Ship it on Monday\n\n{block}");
        let briefed = "Ship it on Monday\n\nBrief: Task\nIts facts.";
        for (sent, attached) in [("Ship it on Monday", false), (listed.as_str(), true), (block, true), (briefed, false), (listed.as_str(), false)] {
            for by_member in [true, false] {
                let told = with_approvals(sent, &note, attached, by_member);
                assert_eq!(told.matches(note.as_str()).count(), 1, "{told}");
                assert_eq!(without_approvals(&told), sent, "{told}");
                assert_eq!(own_words(&told), own_words(sent), "{told}");
                assert!(!within("Deploys need no ask", &own_words(&told)), "{told}");
                assert!(!within("may go ahead without an ask", &own_words(&told)), "{told}");
                assert!(!attached || told.ends_with(block), "what it carries stays last: {told}");
                if by_member {
                    let read = pill_proto::attach::member_words(&told);
                    assert!(!read.contains("Approved by") && !read.contains("pill:brief-context"), "never read as his: {read}");
                }
            }
        }
        // Two of them, or one he pasted: none is his.
        let twice = with_approvals(&with_approvals("Go", &note, false, true), &note, false, true);
        assert_eq!(own_words(&twice), "Go");
        // Its head quoted in a sentence, or with no approval under it, is his.
        for his in [format!("Why does it say {APPROVALS_HEAD}\n- `x`"), format!("Hm.\n\n{APPROVALS_HEAD}")] {
            assert_eq!(own_words(&his), his);
        }
    }

    #[test]
    fn words_are_found_whatever_their_case_and_spacing() {
        assert!(within(
            "Never  send on a Friday",
            "ok.\nnever send on a friday, please"
        ));
        assert!(!within("never send on a Monday", "never send on a friday"));
        assert!(!within("  ", "anything"));
    }
}
