//! Calendar words in a question: month names and years, which past
//! sessions rarely say in words (they carry times, not `February`), so
//! counted by how few sessions hold them they would pass for the rarest,
//! most telling words of a question and push what it is about out of every
//! search. Told apart here, so a search ranks the words it is about first
//! and a month named with its year is searched within that month
//! ([`month_window`]).

use std::collections::HashSet;

use chrono::{Datelike, NaiveDate};
use pill_proto::reads::TimeRange;
use pill_proto::Millis;

/// Month names and their short forms that are always a month.
const MONTHS_ALWAYS: &[(&str, u32)] = &[
    ("january", 1),
    ("jan", 1),
    ("february", 2),
    ("feb", 2),
    ("apr", 4),
    ("april", 4),
    ("june", 6),
    ("jun", 6),
    ("july", 7),
    ("jul", 7),
    ("aug", 8),
    ("september", 9),
    ("sep", 9),
    ("sept", 9),
    ("october", 10),
    ("oct", 10),
    ("november", 11),
    ("nov", 11),
    ("december", 12),
    ("dec", 12),
];

/// Month names that are also everyday words (`may` a modal, `mar` a
/// verb): a month only beside a year (`May 2026`).
const MONTHS_WITH_YEAR: &[(&str, u32)] = &[("may", 5), ("mar", 3)];

/// Month names that are also everyday words (`march` on, `august` company):
/// a month beside a year, or after a word that puts a time (`in March`).
const MONTHS_WITH_YEAR_OR_TIME: &[(&str, u32)] = &[("march", 3), ("august", 8)];

/// Words that put a time before a month's name: `in March`, `since August`.
const TIME_WORDS: &[&str] = &["in", "during", "since", "until", "till", "by", "before", "after", "from", "early", "late", "mid"];

/// The years a bare number is taken as one: four digits, 2020 to 2035.
const YEARS: std::ops::RangeInclusive<u32> = 2020..=2035;

/// The years a number beside a month's name, or written `YYYY-MM`, is
/// taken as: a month says it is one, so a wider span than a bare number.
const YEARS_BY_A_MONTH: std::ops::RangeInclusive<i32> = 1990..=2099;

/// Days a month's search begins before it: what was said just before.
const PAD_BEFORE_DAYS: i64 = 7;
/// Days a month's search goes on after it: summaries and follow-ups
/// written the next month.
const PAD_AFTER_DAYS: i64 = 45;

const DAY_MS: Millis = 86_400_000;

/// A text's words, lower case: letters and digits, anything else parts them.
fn words_of(text: &str) -> Vec<String> {
    text.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).map(str::to_lowercase).collect()
}

/// Whether a word is a bare calendar year ([`YEARS`]).
pub fn is_year(word: &str) -> bool {
    word.len() == 4 && word.bytes().all(|b| b.is_ascii_digit()) && word.parse::<u32>().is_ok_and(|year| YEARS.contains(&year))
}

/// A number beside a month's name taken as its year ([`YEARS_BY_A_MONTH`]).
fn year_by_a_month(word: &str) -> Option<i32> {
    (word.len() == 4 && word.bytes().all(|b| b.is_ascii_digit())).then(|| word.parse::<i32>().ok()).flatten().filter(|year| YEARS_BY_A_MONTH.contains(year))
}

/// A day of a month: one or two digits, 1 to 31 (`May 5 2026`).
fn day(word: &str) -> bool {
    word.len() <= 2 && word.parse::<u32>().is_ok_and(|d| (1..=31).contains(&d))
}

/// The year beside the month named at `at` in `words`: just after it (a
/// day between, or not), or just before it.
fn year_beside(words: &[String], at: usize) -> Option<i32> {
    let after = words.get(at + 1).and_then(|w| year_by_a_month(w));
    let after_day = words.get(at + 1).filter(|w| day(w)).and_then(|_| words.get(at + 2)).and_then(|w| year_by_a_month(w));
    let before = at.checked_sub(1).and_then(|i| year_by_a_month(&words[i]));
    after.or(after_day).or(before)
}

/// The month the word at `at` of `words` names, where it names one there
/// (an everyday word that can be a month's name only beside a year, or
/// after a word that puts a time).
fn month_at(words: &[String], at: usize) -> Option<u32> {
    let word = words[at].as_str();
    let find = |table: &[(&str, u32)]| table.iter().find(|(name, _)| *name == word).map(|&(_, month)| month);
    if let Some(month) = find(MONTHS_ALWAYS) {
        return Some(month);
    }
    if let Some(month) = find(MONTHS_WITH_YEAR) {
        return year_beside(words, at).is_some().then_some(month);
    }
    let month = find(MONTHS_WITH_YEAR_OR_TIME)?;
    let timed = at.checked_sub(1).is_some_and(|i| TIME_WORDS.contains(&words[i].as_str()));
    (timed || year_beside(words, at).is_some()).then_some(month)
}

/// The words of `text` that only say when (lower case, as
/// `registry::significant` gives them): month names where they name a
/// month there, and bare years ([`is_year`]).
pub fn temporal_words(text: &str) -> HashSet<String> {
    let words = words_of(text);
    (0..words.len()).filter(|&at| is_year(&words[at]) || month_at(&words, at).is_some()).map(|at| words[at].clone()).collect()
}

/// When a month begins, in UTC milliseconds.
fn month_start(year: i32, month: u32) -> Option<Millis> {
    let date = NaiveDate::from_ymd_opt(year, month, 1)?;
    Some(i64::from(date.num_days_from_ce() - NaiveDate::from_ymd_opt(1970, 1, 1)?.num_days_from_ce()) * DAY_MS)
}

/// The month after `(year, month)`.
fn next_month(year: i32, month: u32) -> (i32, u32) {
    if month == 12 {
        (year + 1, 1)
    } else {
        (year, month + 1)
    }
}

/// `YYYY-MM` in `text` (`2026-02`, or a date `2026-02-15`): each year and
/// month written so.
fn year_months(text: &str) -> Vec<(i32, u32)> {
    let b = text.as_bytes();
    let mut out = Vec::new();
    let digit = |i: usize| b.get(i).is_some_and(u8::is_ascii_digit);
    for at in 0..b.len() {
        let starts = at == 0 || !b[at - 1].is_ascii_alphanumeric();
        if !starts || !(0..4).all(|i| digit(at + i)) || b.get(at + 4) != Some(&b'-') || !digit(at + 5) || !digit(at + 6) || digit(at + 7) {
            continue;
        }
        let (Ok(year), Ok(month)) = (text[at..at + 4].parse::<i32>(), text[at + 5..at + 7].parse::<u32>()) else { continue };
        if YEARS_BY_A_MONTH.contains(&year) && (1..=12).contains(&month) {
            out.push((year, month));
        }
    }
    out
}

/// The time a question that names a month with its year (`February 2026`,
/// `in Sep 2026`, `December 2025`, `2026-02`) is about, padded so what was
/// said just before and summed up the month after are in it: from a week
/// before the month begins to 45 days after it ends. Several months: from
/// the first to the last. None named so: none.
pub fn month_window(text: &str) -> Option<TimeRange> {
    let words = words_of(text);
    let mut months: Vec<(i32, u32)> = (0..words.len()).filter_map(|at| Some((year_beside(&words, at)?, month_at(&words, at)?))).collect();
    months.extend(year_months(text));
    let first = months.iter().min()?;
    let last = months.iter().max()?;
    let (end_year, end_month) = next_month(last.0, last.1);
    let begins = month_start(first.0, first.1)?;
    let ends = month_start(end_year, end_month)?;
    Some(TimeRange { after: Some(begins - PAD_BEFORE_DAYS * DAY_MS), before: Some(ends + PAD_AFTER_DAYS * DAY_MS) })
}

/// Which time an answer is about: what holds now (the default; curated
/// truth leads, and a change is said as `B (since <date>); previously A`),
/// or what held then (the question names a time, or asks how things were
/// before): the archive's share is lifted so the sessions of that time are
/// not crowded out, and older entries stay eligible.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AsOf {
    Current,
    Historical,
}

impl AsOf {
    pub fn as_str(self) -> &'static str {
        match self {
            AsOf::Current => "current",
            AsOf::Historical => "historical",
        }
    }
}

/// Words and phrases that ask how things were before, not how they are
/// (each matched as whole words). Never a bare `before the` or `before we`:
/// "what is needed before the release?" asks about now. Never a word that
/// a question about now or what is to come says as well: `evolve` ("how
/// should the API evolve?"), `change over` ("what will change over the
/// next sprint?"), `over the months` ("planned over the months ahead"),
/// `used before` ("which key is used before deploying?"), `before and
/// after` ("what do we check before and after a deploy?"), `progression
/// of` ("the progression of onboarding steps"), or a feature named a
/// history ("is there version history for pages?", "where is the decision
/// history kept?"): those only say a question about then is a timeline
/// ([`TIMELINE_MARKERS`]); `history of` asks about then already.
const PAST_MARKERS: &[&str] = &[
    "originally",
    "used to",
    "back in",
    "at first",
    "initially",
    "previously",
    "in the past",
    "at the time",
    "over time",
    "history of",
    "evolved",
    "evolution of",
    "over the years",
    "changed over",
    "previously used",
    "prior to switching",
    "before we adopted",
    "before we replaced",
    "before switching to",
    "timeline of",
    "before we switched",
    "before we changed",
    "before we moved",
    "before switching",
    "before the switch",
    "before the change",
    "before the migration",
    "first version",
    "earliest",
    "last year",
    "last month",
    "ago",
    "started out as",
];

/// Words that ask how something came to be as it is, beside `how` and
/// `has`, `have` or `did` (`how did our deploy strategy change?`): a
/// question about how it changed, not only how it is. Never the noun
/// `progress` ("how has progress been on M5?" asks how it goes now).
const CHANGE_VERBS: &[&str] = &["change", "changed", "shift", "shifted", "develop", "developed", "progressed", "grow", "grew", "evolve", "evolved", "evolving"];

/// Words that put a question in the past, beside a month named with no
/// year.
const PAST_TENSE: &[&str] = &["did", "was", "were", "had"];

/// The year and month `at` is in, in UTC.
fn year_month_of(at: Millis) -> Option<(i32, u32)> {
    let date = chrono::DateTime::<chrono::Utc>::from_timestamp_millis(at)?.date_naive();
    Some((date.year(), date.month()))
}

/// Whether a question asks about another time than now ([`AsOf`]): a range
/// that ends more than a day before `now`; a month with its year, or a
/// date, before the month `now` is in; a bare year before `now`'s; or
/// words that ask how things were before ([`PAST_MARKERS`]). A range open
/// to now (`after` alone: "since Monday"), the month or year now, or a
/// future one (`2027 roadmap`) asks about now. A month named with no year
/// asks about then only where the question is in the past tense (`did`,
/// `was`, `were`, `had`); else about now, even a month still to come this
/// year, which may as well mean the coming one as last year's (`what is
/// planned in March?`, asked in January).
pub fn as_of(question: &str, range: &TimeRange, now: Millis) -> AsOf {
    if range.before.is_some_and(|before| before < now - DAY_MS) {
        return AsOf::Historical;
    }
    let Some((year, month)) = year_month_of(now) else { return AsOf::Current };
    let words = words_of(question);
    let mut named: Vec<(i32, u32)> = (0..words.len()).filter_map(|at| Some((year_beside(&words, at)?, month_at(&words, at)?))).collect();
    named.extend(year_months(question));
    if named.iter().any(|&(y, m)| (y, m) < (year, month)) {
        return AsOf::Historical;
    }
    if words.iter().any(|w| is_year(w) && w.parse::<i32>().is_ok_and(|y| y < year)) {
        return AsOf::Historical;
    }
    // A month named with no year: then only where the question is put in
    // the past ("what did we decide in February?"). A month still to come
    // this year may mean the coming one ("what is planned in March?",
    // asked in January), so the tense decides, not the month.
    let past_tense = words.iter().any(|w| PAST_TENSE.contains(&w.as_str()));
    let month_alone = (0..words.len()).any(|at| year_beside(&words, at).is_none() && month_at(&words, at).is_some());
    if past_tense && month_alone {
        return AsOf::Historical;
    }
    let spaced = format!(" {} ", words.join(" "));
    if PAST_MARKERS.iter().any(|marker| spaced.contains(&format!(" {marker} "))) {
        return AsOf::Historical;
    }
    if asks_how_it_changed(&words) || asks_what_it_started_as(&words) {
        return AsOf::Historical;
    }
    AsOf::Current
}

/// How it changed: `how` then `has`, `have` or `did`, and a word of change
/// after them ("how did our deploy strategy change?"); never a plain `what
/// changed in ...`, which asks what holds now.
fn asks_how_it_changed(words: &[String]) -> bool {
    let Some(how) = words.iter().position(|w| w == "how") else { return false };
    let rest = &words[how + 1..];
    rest.iter().position(|w| matches!(w.as_str(), "has" | "have" | "did")).is_some_and(|aux| rest[aux + 1..].iter().any(|w| CHANGE_VERBS.contains(&w.as_str())))
}

/// What something began as: `what did ... start as` ("what did the deploy
/// rule start as?").
fn asks_what_it_started_as(words: &[String]) -> bool {
    let Some(what) = words.iter().position(|w| w == "what") else { return false };
    let rest = &words[what + 1..];
    rest.first().is_some_and(|w| w == "did") && rest.windows(2).any(|pair| pair[0] == "start" && pair[1] == "as")
}

/// Words and phrases that put a question in the present (each matched as
/// whole words): what holds now, whatever it says of a switch before.
/// Never `still`: "what did we pay while we were still on Heroku?" asks
/// about then.
const PRESENT_MARKERS: &[&str] = &["now", "currently", "current", "today", "latest", "active", "right now", "as of now", "at present"];

/// Whether a question asks explicitly what holds now ([`PRESENT_MARKERS`]):
/// "what is the current deploy host now that we switched?" asks about now,
/// however a planner reads it, so Memory's planner never turns it into a
/// question about then.
pub fn has_present_marker(question: &str) -> bool {
    let spaced = format!(" {} ", words_of(question).join(" "));
    PRESENT_MARKERS.iter().any(|marker| spaced.contains(&format!(" {marker} ")))
}

/// Words and phrases that ask how something went over time: its whole
/// timeline, not one moment of it.
const TIMELINE_MARKERS: &[&str] = &[
    "over time",
    "evolved",
    "evolution of",
    "changed over",
    "timeline of",
    "before and after",
    "progression of",
    "history of",
    "change history",
    "decision history",
    "version history",
    "full history",
];

/// Whether a question asks how something changed, evolved or went over
/// time ([`TIMELINE_MARKERS`], or `how did/has/have ... change`): its answer
/// traces the whole progression in order, so its evidence is read oldest
/// first.
pub fn is_timeline(question: &str) -> bool {
    let words = words_of(question);
    let spaced = format!(" {} ", words.join(" "));
    TIMELINE_MARKERS.iter().any(|marker| spaced.contains(&format!(" {marker} "))) || asks_how_it_changed(&words)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_question_is_about_now_unless_it_names_or_asks_about_another_time() {
        // 2026-12-10, noon.
        let now = month_start(2026, 12).unwrap() + 9 * DAY_MS + DAY_MS / 2;
        let always = TimeRange::ALWAYS;
        for current in [
            "what is the heron gate code?",
            "who reviews a zephyr pull request?",
            "what changed in the deploy rule?",
            "is the plover survey before noon?",
            "What approval is needed before the public release?",
            "what do we do before we ship?",
            "the 2027 roadmap",
            "what is planned for the March launch?",
            "what is planned in March?",
            "what shipped in December 2026?",
            "the 2026 budget",
            "how did the deploy go?",
            "how do we change the deploy rule?",
            "what is our evaluation plan?",
            "who uses the deploy key now?",
            // Words of change about now or what is to come (Review 1).
            "what will change over the next sprint?",
            "which key is used before deploying?",
            "how should the API evolve?",
            "what's planned over the months ahead?",
            "how has progress been on M5?",
            "the evolving retry policy",
        ] {
            assert_eq!(as_of(current, &always, now), AsOf::Current, "{current}");
        }
        for then in [
            "what was the heron gate code in February 2026?",
            "what did we originally pick for the kiwi supplier?",
            "which supplier we used to order from?",
            "back in Sep what was the plan?",
            "what was the rule before we switched hosts?",
            "how has the deploy rule evolved over time?",
            "the 2025 roadmap",
            "notes from 2026-02 on the heron gate",
            "what did we decide in February?",
            "what was the plan in September?",
            "how did our deployment strategy evolve?",
            "how has the review process changed?",
            "how have our hosting choices shifted?",
            "what deploy tool was previously used?",
            "which runner did we use before switching to boat?",
            "how the budget changed over the quarter",
            "how has our auth evolved?",
            "what did we previously use?",
            "how have the review rules evolved since spring?",
            "how has the plan progressed?",
        ] {
            assert_eq!(as_of(then, &always, now), AsOf::Historical, "{then}");
        }
        // A range: open to now is now; one that ended days ago is then.
        assert_eq!(as_of("what is the heron gate code?", &TimeRange { after: Some(now - 3 * DAY_MS), before: None }, now), AsOf::Current);
        assert_eq!(as_of("what is the heron gate code?", &TimeRange { after: None, before: Some(now) }, now), AsOf::Current);
        assert_eq!(as_of("what is the heron gate code?", &TimeRange { after: None, before: Some(now - 30 * DAY_MS) }, now), AsOf::Historical);
        // A month still to come this year, named with no year, may be the
        // coming one: the tense decides, not the month.
        let january = month_start(2026, 1).unwrap() + 5 * DAY_MS;
        assert_eq!(as_of("what is planned in March?", &always, january), AsOf::Current);
        assert_eq!(as_of("what is planned for the March launch?", &always, january), AsOf::Current);
        assert_eq!(as_of("what did we decide in March?", &always, january), AsOf::Historical);
        let march = month_start(2026, 3).unwrap() + 5 * DAY_MS;
        assert_eq!(as_of("notes from the December review", &always, march), AsOf::Current);
        assert_eq!(as_of("what was agreed at the December review?", &always, march), AsOf::Historical);
        assert_eq!(as_of("notes from the February review", &always, march), AsOf::Current);
    }

    #[test]
    fn timeline_and_start_questions_are_about_then() {
        let now = month_start(2026, 12).unwrap() + 9 * DAY_MS;
        for then in [
            "show the change history of the retry policy",
            "version history of the heron gate page",
            "the full history of the plover site",
            "the review process started out as what?",
            "what did the deploy rule start as?",
        ] {
            assert_eq!(as_of(then, &TimeRange::ALWAYS, now), AsOf::Historical, "{then}");
        }
        for current in [
            "what do we start as the default?",
            "where does the release start?",
            "what is the history tab for?",
            // A feature or a routine, not a time (Review 1).
            "what do we check before and after a deploy?",
            "is there version history for pages?",
            "where is the decision history kept?",
            "what is the progression of onboarding steps?",
            "the decision history for the kiwi supplier",
        ] {
            assert_eq!(as_of(current, &TimeRange::ALWAYS, now), AsOf::Current, "{current}");
        }
    }

    #[test]
    fn a_question_that_says_now_is_about_now() {
        for present in [
            "what is the deploy host now that we switched?",
            "which supplier do we currently use?",
            "what is the current retry policy after the change?",
            "who reviews pull requests today?",
            "the latest heron gate code",
            "which rules are active since we replaced the old ones?",
            "Right now, who owns billing?",
            "as of now what was decided?",
            "at present which runner do we use?",
        ] {
            assert!(has_present_marker(present), "{present}");
        }
        for past in [
            "how did our deploy strategy evolve?",
            "what did we originally pick for the kiwi supplier?",
            "which runner did we use before switching to boat?",
            "the knowledge of the nowhere project",
            "the currency we invoiced in last year",
            "the stillwater survey history",
            "what did we pay while we were still on Heroku?",
            "do we still deploy on Fridays?",
        ] {
            assert!(!has_present_marker(past), "{past}");
        }
    }

    #[test]
    fn a_timeline_question_asks_how_things_went_over_time() {
        for timeline in [
            "how has the deploy rule evolved over time?",
            "how did our hosting change?",
            "how have the review rules shifted?",
            "the evolution of the retry policy",
            "timeline of the plover migration",
            "the deploy rule before and after the outage",
            "the progression of our budget",
            "history of the heron gate code",
            "the decision history for the kiwi supplier",
            "version history of the runbook",
            "full history of the plover site",
            "change history of the API",
            "how the budget changed over the quarter",
        ] {
            assert!(is_timeline(timeline), "{timeline}");
        }
        for moment in [
            "what was the heron gate code in February 2026?",
            "what did we originally pick for the kiwi supplier?",
            "how did the deploy go?",
            "what changed in the deploy rule?",
            "what is the current retry policy?",
            "how has progress been on M5?",
        ] {
            assert!(!is_timeline(moment), "{moment}");
        }
    }

    fn set(words: &[&str]) -> HashSet<String> {
        words.iter().map(|w| (*w).to_owned()).collect()
    }

    #[test]
    fn month_names_and_years_say_when_and_everyday_words_do_not() {
        assert_eq!(temporal_words("What did we decide about the kestrel feeder in February 2026?"), set(&["february", "2026"]));
        assert_eq!(temporal_words("in Sep 2026 the plover survey moved"), set(&["sep", "2026"]));
        assert_eq!(temporal_words("Sept notes"), set(&["sept"]));
        // `may` is a month only beside a year.
        assert!(temporal_words("may we march the August committee?").is_empty());
        assert_eq!(temporal_words("what shipped in May 2026"), set(&["may", "2026"]));
        assert_eq!(temporal_words("what shipped 2026 may"), set(&["may", "2026"]));
        assert_eq!(temporal_words("the May 5, 2026 call"), set(&["may", "2026"]));
        // `march` and `august` also after a word that puts a time.
        assert_eq!(temporal_words("what changed in March"), set(&["march"]));
        assert_eq!(temporal_words("since August the gauge drifts"), set(&["august"]));
        assert_eq!(temporal_words("March 2040 plans"), set(&["march"]), "a month beside a year it names: 2040 is no bare year");
        // A bare year: 2020 to 2035 only.
        assert_eq!(temporal_words("the 2019 and 2026 and 2040 budgets"), set(&["2026"]));
        assert!(temporal_words("port 20260 and build 12026").is_empty());
    }

    #[test]
    fn a_month_with_its_year_is_searched_from_a_week_before_to_45_days_after() {
        let day = |y: i32, m: u32, d: u32| i64::from(NaiveDate::from_ymd_opt(y, m, d).unwrap().num_days_from_ce() - NaiveDate::from_ymd_opt(1970, 1, 1).unwrap().num_days_from_ce()) * DAY_MS;
        let feb = month_window("What did we settle about the heron gate in February 2026?").unwrap();
        assert_eq!(feb, TimeRange { after: Some(day(2026, 1, 25)), before: Some(day(2026, 3, 1) + 45 * DAY_MS) });
        assert_eq!(month_window("notes from 2026-02 on the heron gate"), Some(feb));
        assert_eq!(month_window("the 2026-02-15 heron gate review"), Some(feb));
        // December runs into the next year.
        let dec = month_window("December 2025 summary").unwrap();
        assert_eq!(dec, TimeRange { after: Some(day(2025, 11, 24)), before: Some(day(2026, 1, 1) + 45 * DAY_MS) });
        // Two months: from the first to the last.
        let span = month_window("between Sep 2026 and Nov 2026").unwrap();
        assert_eq!((span.after, span.before), (Some(day(2026, 8, 25)), Some(day(2026, 12, 1) + 45 * DAY_MS)));
        // A month alone, a year alone, or a modal: no window.
        for none in ["what happened in February?", "the 2026 roadmap", "may we ship it?", "build 2026-13", "v12026-02"] {
            assert_eq!(month_window(none), None, "{none}");
        }
        assert!(feb.holds(day(2026, 2, 10)) && feb.holds(day(2026, 4, 10)) && !feb.holds(day(2026, 5, 1)));
    }
}
