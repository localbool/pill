//! Answers to what a harness asked.
//!
//! A question that offers options is answered by option. The hub names an
//! option by its id, which is its place among the question's options, and
//! the node gives the harness its own word for it. An answer that names
//! none of the options never reaches the harness: a harness handed words it
//! did not offer may read them as a yes or as a no, and nobody gave either.

use pill_proto::wire::{AskAnswer, AskQuestion};

/// The id of the option at `place` (from 0) among a question's options.
pub fn option_id(place: usize) -> String {
    format!("#{}", place + 1)
}

/// Which of a question's options a label names: by id, or by the option's
/// own word exactly as it was offered.
fn place_of(question: &AskQuestion, label: &str) -> Option<usize> {
    let by_id = label.strip_prefix('#').and_then(|number| number.parse::<usize>().ok()).filter(|number| (1..=question.options.len()).contains(number));
    by_id.map(|number| number - 1).or_else(|| question.options.iter().position(|option| option == label))
}

fn offered(question: &AskQuestion) -> String {
    let options: Vec<String> = question.options.iter().enumerate().map(|(place, option)| format!("{} {option:?}", option_id(place))).collect();
    options.join(", ")
}

/// The answers as the harness is given them: its own word for each option
/// chosen, and words as they are for a question that offers no options.
/// `Err` says why an answer cannot be given; then none of them is.
///
/// An empty list is not an answer but the order to close the ask
/// unanswered, and stays empty.
pub fn in_the_harnesses_words(questions: &[AskQuestion], answers: &[AskAnswer]) -> Result<Vec<AskAnswer>, String> {
    let mut given: Vec<AskAnswer> = Vec::new();
    for answer in answers {
        let Some(question) = questions.iter().find(|question| question.id == answer.question) else {
            return Err(format!("the ask has no question {:?}", answer.question));
        };
        if given.iter().any(|earlier| earlier.question == answer.question) {
            return Err(format!("question {:?} is answered twice", answer.question));
        }
        // A question with no options (or only blank ones, which the hub asks
        // as a question in words) takes words as they are.
        if question.options.iter().all(|option| option.trim().is_empty()) {
            if answer.labels.is_empty() {
                return Err(format!("question {:?} is answered in words, and was given none", question.id));
            }
            given.push(answer.clone());
            continue;
        }
        let mut words: Vec<String> = Vec::new();
        for label in &answer.labels {
            let Some(place) = place_of(question, label) else {
                return Err(format!("{label:?} is none of the options of question {:?}, which are {}", question.id, offered(question)));
            };
            if !words.contains(&question.options[place]) {
                words.push(question.options[place].clone());
            }
        }
        if words.is_empty() {
            return Err(format!("question {:?} was given none of its options, which are {}", question.id, offered(question)));
        }
        if words.len() > 1 && !question.many {
            return Err(format!("question {:?} takes one option and was given {}", question.id, words.len()));
        }
        given.push(AskAnswer { question: question.id.clone(), labels: words });
    }
    Ok(given)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn question(id: &str, options: &[&str], many: bool) -> AskQuestion {
        AskQuestion { id: id.into(), text: "?".into(), options: options.iter().map(|option| (*option).to_owned()).collect(), many, ..AskQuestion::default() }
    }

    fn answer(question: &str, labels: &[&str]) -> AskAnswer {
        AskAnswer { question: question.into(), labels: labels.iter().map(|label| (*label).to_owned()).collect() }
    }

    #[test]
    fn an_option_is_named_by_its_id_and_the_harness_gets_its_own_word() {
        let asked = [question("q1", &["Accept", "Decline"], false), question("q2", &["red", "green", "blue"], true), question("q3", &[], false)];
        let given = in_the_harnesses_words(&asked, &[answer("q1", &["#1"]), answer("q2", &["#3", "#1", "#3"]), answer("q3", &["in my own words"])]).unwrap();
        assert_eq!(given, [answer("q1", &["Accept"]), answer("q2", &["blue", "red"]), answer("q3", &["in my own words"])]);
        // The option's own word, exactly as offered, names it too.
        assert_eq!(in_the_harnesses_words(&asked, &[answer("q1", &["Decline"])]).unwrap(), [answer("q1", &["Decline"])]);
        // Not every question has to be answered, and no answers at all is
        // the order to close the ask unanswered.
        assert_eq!(in_the_harnesses_words(&asked, &[]).unwrap(), []);
    }

    #[test]
    fn a_question_whose_options_are_all_blank_takes_words() {
        let asked = [question("q1", &["", "  "], false)];
        assert_eq!(in_the_harnesses_words(&asked, &[answer("q1", &["Use the shared mailbox"])]).unwrap(), [answer("q1", &["Use the shared mailbox"])]);
    }

    #[test]
    fn an_answer_that_fits_no_option_is_refused_with_the_reason() {
        let asked = [question("q1", &["Accept", "Decline"], false), question("q2", &["red", "green"], true), question("q3", &[], false)];
        let refused = |answers: &[AskAnswer]| in_the_harnesses_words(&asked, answers).unwrap_err();
        // Words a harness could read as a yes or a no that nobody gave.
        let why = refused(&[answer("q1", &["Yes"])]);
        assert!(why.contains("\"Yes\" is none of the options") && why.contains("#1 \"Accept\", #2 \"Decline\""), "{why}");
        assert!(refused(&[answer("q1", &["accept"])]).contains("none of the options"));
        assert!(refused(&[answer("q1", &["#3"])]).contains("none of the options"));
        assert!(refused(&[answer("q1", &["#0"])]).contains("none of the options"));
        assert!(refused(&[answer("q1", &[])]).contains("none of its options"));
        assert!(refused(&[answer("q1", &["#1", "#2"])]).contains("takes one option"));
        assert!(refused(&[answer("q9", &["#1"])]).contains("no question"));
        assert!(refused(&[answer("q1", &["#1"]), answer("q1", &["#2"])]).contains("answered twice"));
        assert!(refused(&[answer("q3", &[])]).contains("given none"));
        // One answer that does not fit, and none of them is given.
        assert!(in_the_harnesses_words(&asked, &[answer("q2", &["#1"]), answer("q1", &["maybe"])]).is_err());
    }
}
