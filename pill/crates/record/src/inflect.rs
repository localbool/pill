//! A conservative English inflectional stemmer, for Memory's matching of a
//! question's words with what was written: `scheduled`, `schedules` and
//! `scheduling` all come to `schedul`, and each finds `schedule`.
//!
//! A stem never matches every word that starts with it: a word of a text
//! says it only where what follows the stem is an inflection ([`says_inflected`]:
//! `passed` finds `pass`, `passes` and `passing`, never `password`). A word
//! asked in its base form (nothing cut, [`says_term`]) also matches as the
//! start of a word, as Memory always has (`sign` finds `signup`).
//!
//! Only plurals, `-ing` (and its plural, `-ings`), `-ed`, the noun a verb
//! makes with `-ment` (`shipments`: `ship`) and a trailing silent `e` are
//! touched, and only in words of five letters or more: a short word (`bed`, `red`, `set`,
//! `ring`, `king`) stays as it is, but for a four-letter plural's `s`
//! (`dogs`: `dog`), as before.

/// The fewest letters a word has for anything but a plural's `s` to be cut.
pub const INFLECT_FEWEST: usize = 5;

fn vowel(c: u8) -> bool {
    matches!(c, b'a' | b'e' | b'i' | b'o' | b'u' | b'y')
}

/// A vowel, `y` not counted: `policy`'s `y` follows a consonant.
fn plain_vowel(c: u8) -> bool {
    matches!(c, b'a' | b'e' | b'i' | b'o' | b'u')
}

fn has_vowel(text: &str) -> bool {
    text.bytes().any(vowel)
}

/// A doubled last consonant made single (`runn`: `run`, `stopp`: `stop`),
/// but for those English words end in doubled (`stall`, `pass`, `staff`,
/// `buzz`), and never down to fewer than three letters (`add`).
fn undoubled(base: &str) -> &str {
    let b = base.as_bytes();
    let n = b.len();
    if n >= 4 && b[n - 1] == b[n - 2] && !vowel(b[n - 1]) && !matches!(b[n - 1], b'l' | b's' | b'f' | b'z') {
        &base[..n - 1]
    } else {
        base
    }
}

/// A trailing silent `e` after a consonant let go (`schedule`: `schedul`,
/// `remove`: `remov`), never of `-ee`, `-oe` or `-ye` (`committee`, `shoe`).
fn without_silent_e(word: &str) -> &str {
    let b = word.as_bytes();
    let n = b.len();
    if n >= INFLECT_FEWEST && b[n - 1] == b'e' && !vowel(b[n - 2]) {
        &word[..n - 1]
    } else {
        word
    }
}

/// Words that end in `-ment` and are no form of the word before it, by how
/// they end: `department` and `apartment` (never `depart`, `apart`),
/// `implement` and `complement`, `increment`, `fragment`, `basement`,
/// `casement`, `installment` (never `install`), `statement` (never `state`,
/// nor `stats` by its stem) and `commitment` (never a repository's `commit`).
const MENT_APART: &[&str] = &["partment", "plement", "crement", "fragment", "basement", "casement", "installment", "statement", "commitment"];

/// The verb a noun in `-ment` or `-ments` (lower case) is made from, as it
/// is written there (`shipments`: `ship`, `management`: `manage`): one of
/// four letters or more with a vowel, ending in a consonant, `e` or `y`
/// (`deployment`: `deploy`; never `docu`, `experi` or `instru`), and never
/// of a word [`MENT_APART`] names. None for any other word (`comment`,
/// `moment`, `element`, `segment`).
fn ment_base(word: &str) -> Option<&str> {
    let noun = word.strip_suffix('s').unwrap_or(word);
    let base = noun.strip_suffix("ment")?;
    let last = *base.as_bytes().last()?;
    let verb = base.len() >= 4 && base.bytes().all(|b| b.is_ascii_lowercase()) && has_vowel(base) && !matches!(last, b'a' | b'i' | b'o' | b'u');
    (verb && !MENT_APART.iter().any(|end| noun.ends_with(end))).then_some(base)
}

/// A word with its plural's ending let go, lower case: `-ies` as `-y`
/// (`policies`: `policy`, `entries`: `entry`), `-sses`, `-xes`, `-ches`,
/// `-shes`, `-zzes` without their `es` (`classes`: `class`, `boxes`: `box`,
/// `patches`: `patch`), else a final `s` of a word of four characters or
/// more, never of `-ss`, `-us` or `-is` (`webhooks`: `webhook`; `class`,
/// `status`, `thesis` stay).
pub fn plural_stem(word: &str) -> String {
    let word = word.to_lowercase();
    if let Some(base) = word.strip_suffix("ies") {
        if base.chars().count() >= 3 && base.bytes().all(|b| b.is_ascii_lowercase()) && !plain_vowel(base.as_bytes()[base.len() - 1]) {
            return format!("{base}y");
        }
    }
    for end in ["sses", "xes", "ches", "shes", "zzes"] {
        if word.ends_with(end) && word.chars().count() > end.len() {
            return word[..word.len() - 2].to_owned();
        }
    }
    if word.chars().count() >= 4 && word.ends_with('s') && !["ss", "us", "is"].iter().any(|end| word.ends_with(end)) {
        return word[..word.len() - 1].to_owned();
    }
    word
}

/// The stem `word` is matched by, lower case ([`says_inflected`]). A word of
/// anything but ASCII letters (`job_start`, `v1.2`, `café`), or of fewer
/// than [`INFLECT_FEWEST`] letters, loses at most its plural's ending
/// ([`plural_stem`]). Otherwise:
///
/// - a plural ([`plural_stem`]: `policies`: `policy`, `classes`: `class`),
///   and an `-ing` noun's plural as its singular is (`findings`: `find`,
///   `settings`: `set`, `warnings`: `warn`);
/// - `-ing` of six letters or more (`stalling`: `stall`, `running`: `run`,
///   `scheduling`: `schedul`), where a vowel is left;
/// - `-ied` as `-y` (`applied`: `apply`), and `-ed` (`pinned`: `pin`,
///   `passed`: `pass`, `deployed`: `deploy`), never `-eed` (`speed`), and
///   only where four letters or more are left (`embed`, `based` stay);
/// - `-ment` and `-ments` as the verb they are made from ([`ment_base`]:
///   `shipments`: `ship`, `management`: `manag`), never `department`;
/// - then a silent `e` after a consonant (`schedule`: `schedul`,
///   `releases`: `releas`). A `y` stays (`ready`, `policy`, `reply`).
pub fn inflect_stem(word: &str) -> String {
    let word = word.to_lowercase();
    if word.len() < INFLECT_FEWEST || !word.bytes().all(|b| b.is_ascii_lowercase()) {
        return plural_stem(&word);
    }
    if let Some(base) = ment_base(&word) {
        return without_silent_e(base).to_owned();
    }
    let plural = plural_stem(&word);
    if plural != word {
        if let Some(stem) = ing_stem(&plural) {
            return stem;
        }
        return without_silent_e(&plural).to_owned();
    }
    if let Some(stem) = ing_stem(&word) {
        return stem;
    }
    if let Some(base) = word.strip_suffix("ied") {
        if base.len() >= 3 && !plain_vowel(base.as_bytes()[base.len() - 1]) {
            return format!("{base}y");
        }
    }
    if let Some(base) = word.strip_suffix("ed") {
        if !word.ends_with("eed") && base.len() >= 4 && has_vowel(base) {
            return without_silent_e(undoubled(base)).to_owned();
        }
    }
    without_silent_e(&word).to_owned()
}

/// The stem of an `-ing` word of six letters or more (`stalling`: `stall`,
/// `running`: `run`, `scheduling`: `schedul`), where a vowel is left; none
/// for any other word (`string`, `thing`).
fn ing_stem(word: &str) -> Option<String> {
    let base = word.strip_suffix("ing")?;
    (word.len() >= 6 && base.len() >= 3 && has_vowel(base)).then(|| without_silent_e(undoubled(base)).to_owned())
}

/// Whether a word of a text (lower case) is a form of `stem` ([`inflect_stem`]):
/// the stem itself, or the stem with an inflection after it (`e`, `s`,
/// `es`, `ed`, `d`, `ing`, `ings`; its last consonant doubled before `ed`,
/// `ing` or `ings`: `run`: `running`, `cancel`: `cancelled`, `set`:
/// `settings`); for a stem ending in a consonant and `y`, `-ies`, `-ied`,
/// `-ie` (`policy`: `policies`, `apply`: `applied`); for one ending in
/// `e`, `-ing` and `-ings` without it (`save`: `saving`, `savings`);
/// for one ending in a doubled consonant, its single form (`cancell`:
/// `cancel`, `cancels`); or the noun in `-ment` or `-ments` made from it
/// ([`ment_base`]: `ship`: `shipments`, `manag`: `management`, never
/// `depart`: `department`). Never a word the stem only starts (`pass`:
/// `password`, `open`: `openai`, `log`: `login`).
pub fn says_inflected(said: &str, stem: &str) -> bool {
    let b = stem.as_bytes();
    let n = b.len();
    if n == 0 {
        return false;
    }
    // Anything but ASCII letters (`日本人`, `café`): no byte of it is read
    // as a letter (a character's bytes can repeat); itself, or with a
    // plural's `s`.
    if !b.iter().all(u8::is_ascii_lowercase) {
        return matches!(said.strip_prefix(stem), Some("" | "s"));
    }
    if let Some(tail) = said.strip_prefix(stem) {
        if matches!(tail, "" | "e" | "s" | "es" | "ed" | "d" | "ing" | "ings") {
            return true;
        }
        let last = b[n - 1];
        if !vowel(last) && last.is_ascii_lowercase() {
            if let Some(rest) = tail.strip_prefix(last as char) {
                if matches!(rest, "ed" | "ing" | "ings") {
                    return true;
                }
            }
        }
    }
    if n >= 3 && b[n - 1] == b'y' && !plain_vowel(b[n - 2]) {
        if let Some(tail) = said.strip_prefix(&stem[..n - 1]) {
            if matches!(tail, "ies" | "ied" | "ie") {
                return true;
            }
        }
    }
    if n >= 2 && b[n - 1] == b'e' {
        if let Some(tail) = said.strip_prefix(&stem[..n - 1]) {
            if matches!(tail, "ing" | "ings") {
                return true;
            }
        }
    }
    if n >= 4 && b[n - 1] == b[n - 2] && !vowel(b[n - 1]) {
        let single = &stem[..n - 1];
        if said == single || said.strip_prefix(single) == Some("s") {
            return true;
        }
    }
    ment_base(said).is_some_and(|base| base == stem || base.strip_suffix('e') == Some(stem))
}

/// Whether a word of a text (lower case) says a question's `term` (lower
/// case, its plural let go): a form of its stem ([`says_inflected`]); and,
/// where the stem is the word as asked (nothing cut), or the word is a noun
/// in `-ment`, as the start of a word too, as Memory always has (`sign`:
/// `signup`, `government`: `governmental`). A word asked in an
/// inflected form never matches by its stem's prefix alone (`passed` never
/// finds `password`).
pub fn says_term(said: &str, term: &str) -> bool {
    let stem = inflect_stem(term);
    ((stem == term || ment_base(term).is_some()) && said.starts_with(term)) || says_inflected(said, &stem)
}

/// How long a term counts as when weighing how much one match of it tells:
/// its stem's length where that is under four letters (`running`: `run`,
/// three), else its own.
pub fn telling_len(term: &str) -> usize {
    let stem = inflect_stem(term).chars().count();
    if stem < 4 {
        stem.min(term.chars().count())
    } else {
        term.chars().count()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every form of a word says it, asked in any of its forms.
    #[test]
    fn the_forms_of_a_word_say_one_another() {
        let families: &[&[&str]] = &[
            &["schedule", "scheduled", "scheduling", "schedules"],
            &["remove", "removed", "removing", "removes"],
            &["create", "created", "creating", "creates"],
            &["stall", "stalled", "stalling", "stalls"],
            &["pass", "passed", "passing", "passes"],
            &["deploy", "deployed", "deploying", "deploys"],
            &["release", "released", "releasing", "releases"],
            &["policy", "policies"],
            &["entry", "entries"],
            &["query", "queries"],
            &["apply", "applied", "applies", "applying"],
            &["copy", "copied", "copies", "copying"],
            &["class", "classes"],
            &["patch", "patched", "patches", "patching"],
            &["box", "boxes"],
            &["fix", "fixes"],
            &["webhook", "webhooks"],
            &["cancel", "cancelled", "cancelling", "cancels"],
            &["run", "running", "runs"],
            &["log", "logged", "logging", "logs"],
            // An `-ing` noun's plural, as its singular is.
            &["find", "finding", "findings"],
            &["warn", "warned", "warning", "warnings"],
            &["set", "setting", "settings"],
            &["build", "building", "buildings"],
            &["save", "saving", "savings"],
            // The noun a verb makes with `-ment`, and its plural.
            &["ship", "ships", "shipped", "shipping", "shipment", "shipments"],
            &["deploy", "deployed", "deploying", "deployment", "deployments"],
            &["attach", "attached", "attaching", "attachment", "attachments"],
            &["assign", "assigned", "assigning", "assignment", "assignments"],
            &["adjust", "adjusted", "adjusting", "adjustment", "adjustments"],
            &["fulfill", "fulfilled", "fulfilling", "fulfillment"],
            &["commit", "commits", "committed", "committing"],
            &["manage", "manages", "managed", "managing", "management"],
            &["settle", "settled", "settling", "settlement", "settlements"],
            &["replace", "replaced", "replacing", "replacement", "replacements"],
            &["improve", "improved", "improving", "improvement", "improvements"],
            &["move", "moving", "movement", "movements"],
            &["agree", "agreement", "agreements"],
        ];
        for family in families {
            for asked in *family {
                let term = plural_stem(asked);
                for said in *family {
                    assert!(says_term(said, &term), "`{asked}` ({term}, stem {}) never finds `{said}`", inflect_stem(&term));
                }
            }
        }
    }

    /// A stem never finds a word it only starts.
    #[test]
    fn a_stem_never_finds_a_word_it_only_starts() {
        let apart = [
            ("passed", "password"),
            ("ready", "readme"),
            ("ready", "reader"),
            ("applied", "application"),
            ("applies", "application"),
            ("reply", "replace"),
            ("retry", "retrieve"),
            ("logged", "login"),
            ("adding", "address"),
            ("pinned", "ping"),
            ("running", "runtime"),
            ("opened", "openai"),
            ("signed", "design"),
            ("scheduled", "scheduler"),
            ("findings", "finder"),
            ("settings", "setup"),
            ("departed", "department"),
            ("departing", "departments"),
            ("department", "depart"),
            ("departments", "departed"),
            ("apartment", "apart"),
            ("compartments", "compart"),
            ("implement", "imple"),
            ("installments", "installed"),
            ("installed", "installment"),
            ("basement", "based"),
            ("statement", "state"),
            ("statement", "stated"),
            ("statements", "stats"),
            ("commitment", "commit"),
            ("commitment", "commits"),
            ("shipments", "shipyard"),
            ("management", "manager"),
        ];
        for (asked, said) in apart {
            assert!(!says_term(said, &plural_stem(asked)), "`{asked}` finds `{said}`");
        }
        // Asked in its base form: the start of a word, as before.
        assert!(says_term("signup", "sign") && says_term("bedrock", "bed"));
        assert!(!says_term("reset", "set"), "never inside a word");
    }

    /// A noun in `-ment` still starts a longer word, as it did before its
    /// verb was its stem.
    #[test]
    fn a_noun_in_ment_still_starts_a_longer_word() {
        for (asked, said) in [("government", "governmental"), ("environment", "environmental"), ("development", "developmental"), ("document", "documentation"), ("implement", "implementation"), ("experiment", "experimental")] {
            assert!(says_term(said, asked), "`{asked}` never finds `{said}`");
        }
    }

    #[test]
    fn named_stems_and_short_words_stay() {
        let cases = [
            ("stalling", "stall"),
            ("running", "run"),
            ("scheduling", "schedul"),
            ("creating", "creat"),
            ("pinned", "pin"),
            ("stopped", "stop"),
            ("passed", "pass"),
            ("scheduled", "schedul"),
            ("removed", "remov"),
            ("deployed", "deploy"),
            ("Scheduled", "schedul"),
            ("policy", "policy"),
            ("policies", "policy"),
            ("applied", "apply"),
            ("applying", "apply"),
            ("ready", "ready"),
            ("reply", "reply"),
            ("adding", "add"),
            ("status", "status"),
            ("thesis", "thesis"),
            ("speed", "speed"),
            ("committee", "committee"),
            ("embed", "embed"),
            ("string", "string"),
            ("cancelled", "cancell"),
            ("settings", "set"),
            ("findings", "find"),
            ("warnings", "warn"),
            ("savings", "sav"),
            ("things", "thing"),
            ("strings", "string"),
            ("shipments", "ship"),
            ("deployment", "deploy"),
            ("management", "manag"),
            ("settlements", "settl"),
            ("Adjustments", "adjust"),
            ("agreement", "agree"),
            // No verb stands before `-ment`: as they were.
            ("comment", "comment"),
            ("comments", "comment"),
            ("moment", "moment"),
            ("element", "element"),
            ("elements", "element"),
            ("segment", "segment"),
            ("payment", "payment"),
            ("document", "document"),
            ("experiment", "experiment"),
            ("instrument", "instrument"),
            ("implement", "implement"),
            ("increments", "increment"),
            ("fragment", "fragment"),
            ("department", "department"),
            ("departments", "department"),
            ("apartment", "apartment"),
            ("compartment", "compartment"),
            ("installments", "installment"),
            ("statement", "statement"),
            ("statements", "statement"),
            ("commitment", "commitment"),
        ];
        for (word, stem) in cases {
            assert_eq!(inflect_stem(word), stem, "{word}");
        }
        for short in ["bed", "red", "set", "ring", "king", "use", "go", "s3"] {
            assert_eq!(inflect_stem(short), short, "{short} stays");
        }
        assert_eq!((inflect_stem("dogs"), inflect_stem("Rules"), inflect_stem("bus")), ("dog".into(), "rule".into(), "bus".into()), "a short plural as before");
        assert_eq!((inflect_stem("job_starts"), inflect_stem("v1.2"), inflect_stem("cafés")), ("job_start".into(), "v1.2".into(), "café".into()), "not only letters: a plural's ending at most");
        assert_eq!((telling_len("running"), telling_len("publishing"), telling_len("bed"), telling_len("logged")), (3, 10, 3, 3));
    }

    /// A word not of ASCII letters is never read byte by byte (`人`,
    /// `も`, `त` end in two equal bytes): itself, its plural's `s`, or as
    /// it is asked, the start of a word.
    #[test]
    fn a_word_not_of_ascii_letters_matches_without_panicking() {
        for word in ["日本人", "子ども", "भारत", "退", "耀", "ッ"] {
            assert!(says_inflected(word, word), "{word}");
            assert!(!says_inflected("other", word) && !says_inflected(&format!("x{word}"), word), "{word}");
            assert!(says_term(word, word) && !says_term("other", word), "{word}");
        }
        assert!(says_term("日本人です", "日本人"), "asked as it is: the start of a word");
        assert!(!says_inflected("日本人です", "日本人"), "never as an inflection");
        assert!(says_term("cafés", "cafés") && says_term("café", "cafés") && says_term("cafés", "café"));
        assert!(!says_term("cafeteria", "cafés"));
        assert_eq!((telling_len("日本人"), inflect_stem("子ども")), (3, "子ども".to_owned()));
    }

    #[test]
    fn a_plural_comes_to_its_singular() {
        let cases = [
            ("policies", "policy"),
            ("entries", "entry"),
            ("queries", "query"),
            ("fixes", "fix"),
            ("boxes", "box"),
            ("patches", "patch"),
            ("classes", "class"),
            ("webhooks", "webhook"),
            ("Rules", "rule"),
            ("class", "class"),
            ("status", "status"),
            ("bus", "bus"),
            ("ties", "tie"),
            ("acme.tests", "acme.test"),
            ("s3", "s3"),
        ];
        for (word, singular) in cases {
            assert_eq!(plural_stem(word), singular, "{word}");
        }
    }
}
