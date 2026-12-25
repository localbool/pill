//! What a harness asks in the middle of a turn.
//!
//! A harness asks one of two things. Leave to act: it wants to run a
//! command or change a file, and asks first. Or a question: it wants a
//! choice made, or words. Either reaches the hub as a piece of the thread's
//! list, with what was asked kept beside it.
//!
//! Nothing here decides. With no judge, every ask becomes an ask for a
//! person in the record, and the harness waits until a member answers it
//! or it is withdrawn. Leave is given only by a member's yes: a no, an ask
//! that is withdrawn and an ask the record would not take all close the
//! harness's question unanswered, which it takes as a refusal.
//!
//! This module is the two translations, as plain functions over data:
//! [`raise_of`] makes the record's ask from what the harness asked, and
//! [`answers_of`] makes what the harness is told from what the member
//! answered. The parts are in the order of the questions, and named `q1`,
//! `q2` and so on, so the one is found from the other by its place.
//!
//! A question that offers options is answered by option, never in words: a
//! label names an option by its place among the question's options, `#1`
//! for the first. The node gives the harness its own word for it. So a
//! harness is never handed words it could read as a yes or a no that
//! nobody gave.
//!
//! A member may answer any part in words instead. Leave to act answered in
//! words is a no to the harness, and a question with options answered in
//! words is closed unanswered; the words themselves reach the thread as a
//! message the record queues on it (`tell_asker`), which it reads next.

use pill_proto::ask::{AnswerValue, Ask, AskState, NewPart, PartSpec};
use pill_proto::command::AskRaise;
use pill_proto::wire::{AskAnswer, AskDetail, AskKind, AskQuestion};
use pill_proto::{AskId, ThreadId};

/// The most of a question that is shown as an ask's title.
const TITLE_MOST: usize = 80;

fn first_line(text: &str, most: usize) -> String {
    let line = text.lines().map(str::trim).find(|line| !line.is_empty()).unwrap_or_default();
    match line.char_indices().nth(most) {
        Some((at, _)) => format!("{}…", line[..at].trim_end()),
        None => line.to_owned(),
    }
}

fn part_id(index: usize) -> String {
    format!("q{}", index + 1)
}

/// The label that names a question's option by its place, counted from one.
fn option_at(index: usize) -> String {
    format!("#{}", index + 1)
}

/// The part that fits one question.
fn part_of(kind: AskKind, question: &AskQuestion, place: &str) -> PartSpec {
    let header = question.header.trim();
    let text = question.text.trim();
    match kind {
        // An action, with what the harness says of it. Where it would act
        // is the thread's own place; how to undo it the harness does not say.
        AskKind::Approve => PartSpec::Approve {
            action: if header.is_empty() { "Leave to act".to_owned() } else { header.to_owned() },
            does: if text.is_empty() { "The harness did not say what it would do.".to_owned() } else { text.to_owned() },
            place: place.to_owned(),
            undo: "The harness did not say how to undo it.".to_owned(),
        },
        AskKind::Input if question.options.iter().any(|option| !option.trim().is_empty()) => PartSpec::Pick {
            question: if text.is_empty() { header.to_owned() } else { text.to_owned() },
            from: question.options.iter().filter(|option| !option.trim().is_empty()).cloned().collect(),
            at_most: (!question.many).then_some(1),
        },
        AskKind::Input => PartSpec::Text {
            question: match (text.is_empty(), header.is_empty()) {
                (false, _) => text.to_owned(),
                (true, false) => header.to_owned(),
                (true, true) => "The harness asks for an answer in words.".to_owned(),
            },
            multiline: question.multiline,
            initial: String::new(),
            placeholder: String::new(),
        },
    }
}

/// The record's ask for what a harness asked. `place` says where the thread
/// runs, in words a person can read.
pub fn raise_of(thread: &ThreadId, ask: &AskId, detail: &AskDetail, place: &str) -> AskRaise {
    let first = detail.questions.first();
    let header = first.map(|question| question.header.trim()).unwrap_or_default();
    let title = match (detail.kind, header.is_empty()) {
        (AskKind::Approve, false) => header.to_owned(),
        _ => first.map(|question| first_line(&question.text, TITLE_MOST)).unwrap_or_default(),
    };
    let title = match (title.is_empty(), detail.kind) {
        (false, _) => title,
        (true, AskKind::Approve) => "Leave to act".to_owned(),
        (true, AskKind::Input) => "A question from the harness".to_owned(),
    };
    let parts = detail
        .questions
        .iter()
        .enumerate()
        .map(|(index, question)| NewPart {
            id: Some(part_id(index)),
            spec: part_of(detail.kind, question, place),
            required: true,
            recommended: None,
            on: None,
            blocks: Vec::new(),
            when: None,
        })
        .collect();
    AskRaise {
        deliverables: Vec::new(),
        retention_sources: Default::default(),
        kept_media: Vec::new(),
        project: None,
        id: Some(ask.clone()),
        item: None,
        thread: Some(thread.clone()),
        to: None,
        title,
        attachments: Vec::new(),
        // The turn that asks is running and waits by itself. The ask is
        // withdrawn when that turn ends, so it never holds up a later one.
        blocking: false,
        gate: None,
        gates: Vec::new(),
        parts,
        together: false,
        brief: Default::default(),
        blocks: Vec::new(),
    }
}

/// The parts of an ask that gave leave: answered yes, or yes from now on.
/// The record is told each is being acted on before the harness hears it.
pub fn leave_given(row: &Ask, detail: &AskDetail) -> Vec<String> {
    if detail.kind != AskKind::Approve || row.state != AskState::Answered {
        return Vec::new();
    }
    row.parts
        .iter()
        .filter(|part| {
            matches!(part.answer.as_ref().map(|answer| &answer.value), Some(AnswerValue::Yes | AnswerValue::Always { .. }))
        })
        .map(|part| part.id.clone())
        .collect()
}

/// What the harness is told. Empty closes its question unanswered: leave is
/// then refused, and a question is said to have been dismissed.
///
/// For leave to act, only the first of the question's options lets the
/// harness go ahead, so a yes is that option and a no is the one after it,
/// whatever their words. A choice is the options chosen, each by its place.
/// `refused` names parts whose yes may not be used after all: they are
/// answered as a no.
pub fn answers_of(row: &Ask, detail: &AskDetail, refused: &[String]) -> Vec<AskAnswer> {
    if row.state != AskState::Answered {
        return Vec::new();
    }
    let mut answers = Vec::new();
    for (index, question) in detail.questions.iter().enumerate() {
        let id = part_id(index);
        let Some(value) = row.part(&id).and_then(|part| part.answer.as_ref()).map(|answer| &answer.value) else { continue };
        let labels: Vec<String> = match (detail.kind, value) {
            (AskKind::Approve, AnswerValue::Yes | AnswerValue::Always { .. }) if !refused.contains(&id) => {
                question.options.first().map(|_| option_at(0)).into_iter().collect()
            }
            (AskKind::Approve, _) => question.options.get(1).map(|_| option_at(1)).into_iter().collect(),
            (AskKind::Input, AnswerValue::Chosen { options }) => options
                .iter()
                .filter_map(|chosen| question.options.iter().position(|option| option == chosen))
                .map(option_at)
                .collect(),
            // Words for a question that offers options name none of them:
            // the question is closed, and the words reach the thread as a
            // message instead.
            (AskKind::Input, AnswerValue::Text { .. }) if question.options.iter().any(|option| !option.trim().is_empty()) => Vec::new(),
            (AskKind::Input, AnswerValue::Text { text }) => vec![text.clone()],
            (AskKind::Input, _) => Vec::new(),
        };
        if !labels.is_empty() {
            answers.push(AskAnswer { question: question.id.clone(), labels });
        }
    }
    answers
}

// ------------------------------------------------------- answers gone unused

/// What a notice that an answer went nowhere is kept under: one per ask,
/// however often (or by whichever path) it is found.
pub(crate) fn answered_unused_key(ask: &pill_proto::AskId) -> String {
    format!("ask-answered-unused:{ask}")
}

/// Whether `row` is an ask the hub raised for something that waits on it (a
/// harness, a hosted MCP server's elicitation) that was answered with none
/// of its answers used: an answer that, once nothing waits on the ask any
/// more, reached nobody. An ask withdrawn, still open, or whose yes was
/// recorded as acted on is not.
pub(crate) fn answered_unused(row: &pill_proto::Ask) -> bool {
    row.state == pill_proto::AskState::Answered && matches!(row.raised.by, pill_proto::Actor::Hub) && row.parts.iter().all(|part| part.answer.as_ref().is_none_or(|answer| answer.used.is_none()))
}

/// Who stopped waiting on `row`, as its member reads it: a hosted MCP
/// server's elicitation (one `approve` part, never blocking, raised by
/// `mcp_proxy::McpHub::elicit`) names where it acts, its host left off
/// (`Google Workspace · Gmail`); any other is a harness's.
pub(crate) fn asker_of(row: &pill_proto::Ask) -> String {
    let place = (!row.blocking)
        .then(|| row.parts.iter().find(|part| part.id == crate::remote_mcp_elicit::APPROVE))
        .flatten()
        .and_then(|part| match &part.spec {
            pill_proto::PartSpec::Approve { place, .. } => Some(place.as_str()),
            _ => None,
        });
    match place {
        Some(place) => {
            let shown = place.rsplit_once(" \u{00b7} ").map_or(place, |(server, _host)| server).trim();
            if shown.is_empty() { "the MCP server".to_owned() } else { shown.to_owned() }
        }
        None => "the thread's harness".to_owned(),
    }
}

/// Says to the member, once, that their answer to `ask` came after what
/// asked ([`asker_of`]) stopped waiting on it, so it was never sent: called
/// only once nothing waits on the ask any more (RB-2a, the runner's
/// withdrawals and its harness asks; RB-2b, `mcp_proxy::OpenElicit`).
/// Nothing for an ask not [`answered_unused`]. Whether it was said (now, or
/// before under the same key).
pub(crate) async fn notice_answered_unused(record: &crate::record::Record, ask: &pill_proto::AskId) -> bool {
    let id = ask.clone();
    let Some(row) = record.read(move |store| store.find::<pill_proto::Ask>(id.as_str())).await.ok().flatten() else { return false };
    if !answered_unused(&row) {
        return false;
    }
    let key = answered_unused_key(ask);
    let text = format!("Your answer to \u{201c}{}\u{201d} arrived after {} stopped waiting, so it wasn't sent.", row.title.trim(), asker_of(&row));
    let post = pill_proto::Command::NoticePost(pill_proto::command::NoticePost { deliverables: Vec::new(), links: Vec::new(), id: None, text, key: Some(key.clone()), project: None, thread: row.thread.clone(), supersedes: Vec::new() });
    match record.hub(format!("notice:{key}"), post).await {
        Ok(_) => true,
        Err(err) => {
            eprintln!("pill-hub: the notice that an answer to {ask} went unused could not be posted: {err}");
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pill_proto::ask::{Part, PartAnswer};
    use pill_proto::wire::AskState as Asked;
    use pill_proto::{Actor, IdGen, MemberId, Revision, Stamp};

    fn question(id: &str, header: &str, text: &str, options: &[&str], many: bool) -> AskQuestion {
        AskQuestion {
            id: id.into(),
            header: header.into(),
            text: text.into(),
            options: options.iter().map(|option| (*option).to_owned()).collect(),
            many,
            multiline: false,
            prefill: None,
        }
    }

    /// The ask's row, as the record would hold it once each part has the
    /// answer given here.
    fn row(raise: &AskRaise, answers: &[Option<AnswerValue>]) -> Ask {
        let member: MemberId = IdGen::new().id(1);
        let parts: Vec<Part> = raise
            .parts
            .iter()
            .zip(answers)
            .map(|(part, value)| Part {
                id: part.id.clone().unwrap(),
                spec: part.spec.clone(),
                required: part.required,
                recommended: None,
                on: None,
                answer: value.clone().map(|value| PartAnswer {
                    note_files: Vec::new(),
                    note_stored: Vec::new(),
                    note_refs: Vec::new(),
                    approved_for: None,
                    value,
                    by: Some(member.clone()),
                    hive: None,
                    at: 2,
                    through: String::new(),
                    on: Default::default(),
                    used: None,
                    note: String::new(),
                    lapsed: None,
                }),
                asked_again: None,
                blocks: Vec::new(),
                when: None,
                updated_rev: Revision::ZERO,
                edited_by_member: false,
                edited_rev: None,
            })
            .collect();
        let state = if parts.iter().all(|part| part.answer.is_some()) { AskState::Answered } else { AskState::Open };
        Ask {
            retention_sources: Default::default(),
            merged: Vec::new(),
            combined: None,
            on_channel: None,
            channel_prompt: None,
            from: pill_proto::AskFrom::Pill,
            id: raise.id.clone().unwrap(),
            item: None,
            thread: raise.thread.clone(),
            to: None,
            for_hive: None,
            for_hive_sandbox: None,
            via: None,
            title: raise.title.clone(),
            attachments: Vec::new(),
            blocking: false,
            gate: None,
            gates: Vec::new(),
            state,
            parts,
            together: false,
            raised: Stamp { by: Actor::Hub, at: 1 },
            withdrawn: None,
            held: None,
            surfaced_at: None,
            surfaced_rev: None,
            proved: Vec::new(),
            turn: None,
            project: None,
            behind: 0,
            own_rev: None,
            pinned_deliverables_count: 0,
            pins_rev: Revision::ZERO,
            rev: Revision::ZERO,
            created_rev: Revision::ZERO,
            brief: Default::default(),
            blocks: Vec::new(),
            updates: Vec::new(),
            retired_parts: Vec::new(),
            record_raised: false,
            always_scope: None,
            from_routine: None,
        }
    }

    fn ids() -> (ThreadId, AskId) {
        let mut ids = IdGen::new();
        (ids.id(1), ids.id(1))
    }

    #[test]
    fn leave_to_act_is_an_approve_part_and_only_a_yes_gives_it() {
        let (thread, ask) = ids();
        let asked = question("the-engines-id", "Approve command", "It wants to run `make clean`. Allow it?", &["Yes", "No"], false);
        let detail = AskDetail { kind: AskKind::Approve, state: Asked::Open, questions: vec![asked], answers: Vec::new() };
        let raise = raise_of(&thread, &ask, &detail, "On the machine");
        assert_eq!((raise.id.as_ref(), raise.thread.as_ref(), raise.title.as_str()), (Some(&ask), Some(&thread), "Approve command"));
        assert!(!raise.blocking && raise.to.is_none(), "any member may answer, and no later turn waits on it");
        assert!(pill_proto::ask::check_parts(&raise.parts).is_empty(), "the record takes it as it is");
        match &raise.parts[0].spec {
            PartSpec::Approve { action, does, place, .. } => {
                assert_eq!((action.as_str(), place.as_str()), ("Approve command", "On the machine"));
                assert!(does.contains("make clean"));
            }
            other => panic!("{other:?}"),
        }

        let yes = row(&raise, &[Some(AnswerValue::Yes)]);
        assert_eq!(leave_given(&yes, &detail), ["q1"]);
        // The first option gives leave and the second refuses it, each
        // named by its place and not by its word.
        assert_eq!(answers_of(&yes, &detail, &[]), [AskAnswer { question: "the-engines-id".into(), labels: vec!["#1".into()] }]);
        // A yes the record will not let be used is a no to the harness.
        assert_eq!(answers_of(&yes, &detail, &["q1".into()])[0].labels, ["#2"]);
        let always = row(&raise, &[Some(AnswerValue::Always { limits: Default::default() })]);
        assert_eq!(answers_of(&always, &detail, &[])[0].labels, ["#1"]);
        let no = row(&raise, &[Some(AnswerValue::No)]);
        assert!(leave_given(&no, &detail).is_empty());
        assert_eq!(answers_of(&no, &detail, &[])[0].labels, ["#2"]);
        // Options in other words, as some harnesses ask: the same places.
        let other = AskDetail { questions: vec![question("x", "Run it?", "It wants to run it.", &["Accept", "Decline"], false)], ..detail.clone() };
        assert_eq!(answers_of(&yes, &other, &[])[0].labels, ["#1"]);
        assert_eq!(answers_of(&no, &other, &[])[0].labels, ["#2"]);
        // Not answered, or withdrawn: the harness's question closes unanswered.
        let open = row(&raise, &[None]);
        assert!(answers_of(&open, &detail, &[]).is_empty() && leave_given(&open, &detail).is_empty());
        let mut withdrawn = yes.clone();
        withdrawn.state = AskState::Withdrawn;
        assert!(answers_of(&withdrawn, &detail, &[]).is_empty() && leave_given(&withdrawn, &detail).is_empty());

        // Leave asked with nothing to choose from cannot be given: there is
        // no first option to answer with.
        let bare = AskDetail { questions: vec![question("x", "", "", &[], false)], ..detail.clone() };
        let raise = raise_of(&thread, &ask, &bare, "On the machine");
        assert_eq!(raise.title, "Leave to act");
        assert!(pill_proto::ask::check_parts(&raise.parts).is_empty());
        assert!(answers_of(&row(&raise, &[Some(AnswerValue::Yes)]), &bare, &[]).is_empty());
    }

    #[test]
    fn words_never_give_leave_nor_name_an_option() {
        let (thread, ask) = ids();
        let words = || Some(AnswerValue::Text { text: "Not yet: run the tests first.".into() });

        // Leave to act answered in words: a no, and no leave given.
        let asked = question("leave", "Approve command", "It wants to run `make clean`.", &["Yes", "No"], false);
        let detail = AskDetail { kind: AskKind::Approve, state: Asked::Open, questions: vec![asked], answers: Vec::new() };
        let raise = raise_of(&thread, &ask, &detail, "On the machine");
        assert!(raise.parts[0].spec.takes(&AnswerValue::Text { text: "Not yet".into() }).is_ok());
        let in_words = row(&raise, &[words()]);
        assert!(leave_given(&in_words, &detail).is_empty(), "words give no leave");
        assert_eq!(answers_of(&in_words, &detail, &[])[0].labels, ["#2"]);

        // A question with options answered in words: closed unanswered,
        // never handed words that name none of its options. A question in
        // words still takes them.
        let questions = vec![
            question("one-of", "Question", "Which way should it go?", &["North", "South"], false),
            question("in-words", "", "What should the title say?", &[], false),
        ];
        let detail = AskDetail { kind: AskKind::Input, state: Asked::Open, questions, answers: Vec::new() };
        let raise = raise_of(&thread, &ask, &detail, "On the machine");
        let answered = row(&raise, &[words(), Some(AnswerValue::Text { text: "A plain title".into() })]);
        assert_eq!(answers_of(&answered, &detail, &[]), [AskAnswer { question: "in-words".into(), labels: vec!["A plain title".into()] }]);
        let only = AskDetail { questions: detail.questions[..1].to_vec(), ..detail.clone() };
        let raise = raise_of(&thread, &ask, &only, "On the machine");
        assert!(answers_of(&row(&raise, &[words()]), &only, &[]).is_empty(), "closed unanswered");

        // Options that are all blank: asked as a question in words, and the
        // words go to the harness as they are.
        let blank = AskDetail { questions: vec![question("blank", "", "What now?", &["", " "], false)], ..detail.clone() };
        let raise = raise_of(&thread, &ask, &blank, "On the machine");
        assert!(matches!(&raise.parts[0].spec, PartSpec::Text { .. }));
        assert_eq!(answers_of(&row(&raise, &[words()]), &blank, &[]), [AskAnswer { question: "blank".into(), labels: vec!["Not yet: run the tests first.".into()] }]);
    }

    #[test]
    fn a_question_becomes_the_parts_that_fit() {
        let (thread, ask) = ids();
        let questions = vec![
            question("one-of", "Question", "Which way should it go?", &["North", "South"], false),
            question("some-of", "Question", "Which checks should run?", &["Fast", "Slow", "All"], true),
            question("in-words", "", "What should the title say?", &[], false),
            question("no-words", "A name", "", &[], false),
        ];
        let detail = AskDetail { kind: AskKind::Input, state: Asked::Open, questions, answers: Vec::new() };
        let raise = raise_of(&thread, &ask, &detail, "On the machine");
        assert_eq!(raise.title, "Which way should it go?");
        assert!(pill_proto::ask::check_parts(&raise.parts).is_empty());
        let ids: Vec<&str> = raise.parts.iter().filter_map(|part| part.id.as_deref()).collect();
        assert_eq!(ids, ["q1", "q2", "q3", "q4"]);
        assert!(matches!(&raise.parts[0].spec, PartSpec::Pick { at_most: Some(1), from, .. } if from == &["North", "South"]));
        assert!(matches!(&raise.parts[1].spec, PartSpec::Pick { at_most: None, from, .. } if from.len() == 3));
        assert!(matches!(&raise.parts[2].spec, PartSpec::Text { question, .. } if question == "What should the title say?"));
        assert!(matches!(&raise.parts[3].spec, PartSpec::Text { question, .. } if question == "A name"));

        let answered = row(
            &raise,
            &[
                Some(AnswerValue::Chosen { options: vec!["South".into()] }),
                Some(AnswerValue::Chosen { options: vec!["Fast".into(), "All".into()] }),
                Some(AnswerValue::Text { text: "A plain title".into() }),
                Some(AnswerValue::Text { text: "Its name".into() }),
            ],
        );
        assert!(leave_given(&answered, &detail).is_empty(), "a question gives no leave");
        let told = answers_of(&answered, &detail, &[]);
        let said: Vec<(&str, Vec<&str>)> =
            told.iter().map(|answer| (answer.question.as_str(), answer.labels.iter().map(String::as_str).collect())).collect();
        assert_eq!(
            said,
            [("one-of", vec!["#2"]), ("some-of", vec!["#1", "#3"]), ("in-words", vec!["A plain title"]), ("no-words", vec!["Its name"])],
            "options by their place, words as they are"
        );
        // A long question is cut for the title, never for the part.
        let long = "word ".repeat(40);
        let detail = AskDetail { questions: vec![question("q", "", &long, &[], false)], ..detail };
        let raise = raise_of(&thread, &ask, &detail, "On the machine");
        assert!(raise.title.chars().count() <= TITLE_MOST + 1 && raise.title.ends_with('…'));
        assert!(matches!(&raise.parts[0].spec, PartSpec::Text { question, .. } if question == long.trim()));
    }
}
