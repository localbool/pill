//! Text an iMessage card's bubble may carry (`card_safe_text`).
//!
//! iMessage runs data detectors over a card's body text (its fallback
//! text, else its caption). When they find a time, a date or a day word
//! such as "today", the balloon renders as a plain text bubble instead of
//! the card, even with the right app installed. Card text therefore keeps
//! only the words around those values; the page behind the card carries
//! the times and dates. A port of the Robob Cards bridge's `cardSafeText`
//! and `cardLayout`, pattern for pattern.
//!
//! Here, beside the protocol, so the hub (which lays a card's bubble out)
//! and every channel plugin that sends app cards (which cleans what it is
//! given again before the provider sees it) share one sanitizer.

use std::sync::OnceLock;

use regex::Regex;

const MONTH: &str = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const WEEKDAY: &str = "(?:mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?|sun)day";
const DAY_WORD: &str = "(?:today|tonight|tomorrow|yesterday|this (?:morning|afternoon|evening|week(?:end)?)|next week(?:end)?|last night)";
const ORDINAL: &str = r"\d{1,2}(?:st|nd|rd|th)?";

/// What a caption shows when it was nothing but a time or a date.
pub const BLANK_CAPTION: &str = "Open card";

struct Patterns {
    detected: Vec<Regex>,
    spaces: Regex,
    commas: Regex,
    dashes: Regex,
    parens: Regex,
    edge: Regex,
}

fn patterns() -> &'static Patterns {
    static PATTERNS: OnceLock<Patterns> = OnceLock::new();
    PATTERNS.get_or_init(|| {
        let ci = |p: &str| Regex::new(&format!("(?i){p}")).expect("a card text pattern compiles");
        Patterns {
            detected: vec![
                // ISO and numeric dates: 2026-10-24, 24/10, 10.24.2026 (a bare "2.5" stays a number).
                ci(r"\b\d{4}-\d{1,2}-\d{1,2}(?:[T ]\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?\b"),
                ci(r"\b\d{1,2}/\d{1,2}(?:/\d{2,4})?\b"),
                ci(r"\b\d{1,2}\.\d{1,2}\.\d{2,4}\b"),
                // "Oct 24", "October 24th, 2026", "24 Oct 2026", "24th of October".
                ci(&format!(r"\b{MONTH}\.?\s+{ORDINAL}(?:,?\s+\d{{4}})?\b")),
                ci(&format!(r"\b{ORDINAL}\s+(?:of\s+)?{MONTH}\b\.?(?:,?\s+\d{{4}})?")),
                // Clock times: 14:35, 8:15:30, 9 pm, 9.30am.
                ci(r"\b\d{1,2}:\d{2}(?::\d{2})?(?:\s*[ap]\.?m\b\.?)?"),
                ci(r"\b\d{1,2}\.\d{2}\s*[ap]\.?m\b\.?"),
                ci(r"\b\d{1,2}\s*[ap]\.?m\b\.?"),
                ci(r"\b(?:noon|midnight)\b"),
                ci(&format!(r"\b{WEEKDAY}s?\b")),
                ci(&format!(r"\b{DAY_WORD}\b")),
            ],
            spaces: Regex::new(r"[^\S\n]+").expect("compiles"),
            commas: Regex::new(r"\s*([,;])(?:\s*[,;])+").expect("compiles"),
            dashes: Regex::new(r"(\s[·•|–—-])(?:\s*[·•|–—-])+").expect("compiles"),
            parens: Regex::new(r"\(\s*\)").expect("compiles"),
            // Connectors a removed value leaves dangling at either end ("Departs at", "from - to").
            edge: ci(r"^(?:[\s,;:·•|@–—-]+|(?:at|on|by|from|until|till|for|due|since)\b)+|(?:[\s,;:·•|@–—-]+|\b(?:at|on|by|from|until|till|for|due|since))+$"),
        }
    })
}

/// `text` with its times, dates and day words taken out, and the
/// separators and connectors they leave behind.
pub fn card_safe_text(text: &str) -> String {
    let p = patterns();
    let mut clean = text.to_owned();
    for pattern in &p.detected {
        clean = pattern.replace_all(&clean, " ").into_owned();
    }
    clean = p.spaces.replace_all(&clean, " ").into_owned();
    clean = p.commas.replace_all(&clean, "$1").into_owned();
    clean = p.dashes.replace_all(&clean, "$1").into_owned();
    clean = p.parens.replace_all(&clean, "").into_owned();
    loop {
        let next = p.edge.replace_all(&clean, "").trim().to_owned();
        if next == clean {
            return clean;
        }
        clean = next;
    }
}

/// A card bubble's text, each field cleaned ([`card_safe_text`]).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct CardText {
    pub caption: Option<String>,
    pub subcaption: Option<String>,
    pub trailing_caption: Option<String>,
    pub trailing_subcaption: Option<String>,
    pub summary: Option<String>,
}

/// The text a card's bubble shows, as sent: each field cleaned, a field
/// cleaned to nothing left out, and none when no caption was given. A
/// caption that was nothing but a time or a date becomes
/// [`BLANK_CAPTION`]; the page still has the details.
pub fn card_layout(card: &CardText) -> Option<CardText> {
    let clean = |field: &Option<String>| field.as_deref().map(card_safe_text).filter(|text| !text.is_empty());
    let layout = CardText {
        caption: clean(&card.caption),
        subcaption: clean(&card.subcaption),
        trailing_caption: clean(&card.trailing_caption),
        trailing_subcaption: clean(&card.trailing_subcaption),
        summary: clean(&card.summary),
    };
    if layout.caption.is_some() || layout.subcaption.is_some() || layout.trailing_caption.is_some() || layout.trailing_subcaption.is_some() {
        return Some(layout);
    }
    let given = |field: &Option<String>| field.as_deref().is_some_and(|text| !text.trim().is_empty());
    if ![&card.caption, &card.subcaption, &card.trailing_caption, &card.trailing_subcaption].into_iter().any(given) {
        return None;
    }
    Some(CardText { caption: Some(BLANK_CAPTION.to_owned()), ..layout })
}

/// The iMessage app a line's cards open in (`card_app` and the
/// `card_*` settings of a line that sends cards): Apple's extension
/// identity, as Sendblue's `app_card` and Photon's mini app take it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CardApp {
    pub app_name: String,
    /// The Messages extension's bundle id, never its containing app's.
    pub extension_bundle_id: String,
    /// The extension's 10-character Apple Team ID.
    pub team_id: String,
    /// Where someone without it is sent to get it, where it is listed.
    pub app_store_id: Option<u64>,
}

/// The `card_app` setting's choices.
pub const CARD_APP_OFF: &str = "off";
pub const CARD_APP_CUSTOM: &str = "custom";

impl CardApp {
    /// A line's card app from its settings (`setting` gives one trimmed,
    /// none when empty): `card_app` `off` or `custom`, its default
    /// `default`; `custom` (or no `card_app` with the `card_*` fields given)
    /// names its own app with `card_app_name`, `card_extension_bundle_id`,
    /// `card_team_id` and, optionally, `card_app_store_id`. Refused, saying
    /// why, for a choice it does not know or an identity Apple would not
    /// take.
    pub fn of_settings(setting: impl Fn(&str) -> Option<String>, default: &str) -> Result<Option<CardApp>, String> {
        let named = setting("card_extension_bundle_id").is_some() || setting("card_team_id").is_some() || setting("card_app_name").is_some();
        let chosen = setting("card_app").unwrap_or_else(|| if named { CARD_APP_CUSTOM.to_owned() } else { default.to_owned() });
        match chosen.as_str() {
            CARD_APP_OFF => Ok(None),
            CARD_APP_CUSTOM => {
                let (Some(app_name), Some(extension_bundle_id), Some(team_id)) = (setting("card_app_name"), setting("card_extension_bundle_id"), setting("card_team_id")) else {
                    return Err("a card app of your own needs its name, its Messages extension's bundle id and its Team ID".into());
                };
                let app_store_id = match setting("card_app_store_id") {
                    Some(id) => Some(id.parse::<u64>().ok().filter(|id| *id > 0).ok_or("card_app_store_id is the app's number on the App Store")?),
                    None => None,
                };
                let app = CardApp { app_name, extension_bundle_id, team_id, app_store_id };
                app.sound()?;
                Ok(Some(app))
            }
            other => Err(format!("card_app {other:?} is not one of off or custom")),
        }
    }

    /// Whether Apple would take it: a name of at most 100 characters, a
    /// bundle id with no `:` of at most 255, a Team ID of 10 uppercase
    /// letters and digits.
    pub fn sound(&self) -> Result<(), String> {
        if self.app_name.trim().is_empty() || self.app_name.chars().count() > 100 {
            return Err("card_app_name is 1 to 100 characters".into());
        }
        let bundle = &self.extension_bundle_id;
        if bundle.is_empty() || bundle.len() > 255 || !bundle.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_')) {
            return Err("card_extension_bundle_id is a bundle id such as com.example.app.MessagesExtension".into());
        }
        if self.team_id.len() != 10 || !self.team_id.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit()) {
            return Err("card_team_id is the 10-character Apple Team ID (uppercase letters and digits)".into());
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn times_dates_and_day_words_go_with_their_connectors() {
        assert_eq!(card_safe_text("Departs at 14:35"), "Departs");
        assert_eq!(card_safe_text("Flight EK 202 on 2026-10-24"), "Flight EK 202");
        assert_eq!(card_safe_text("Dinner tomorrow at 9 pm"), "Dinner");
        assert_eq!(card_safe_text("Report due Oct 24th, 2026"), "Report");
        assert_eq!(card_safe_text("Standup every Monday"), "Standup every");
        assert_eq!(card_safe_text("Invoice 24/10 · paid"), "Invoice · paid");
        // As the bridge does: the space before the emptied brackets stays.
        assert_eq!(card_safe_text("Meeting (10:00) with Example Co"), "Meeting  with Example Co");
        assert_eq!(card_safe_text("from 9am - 5pm"), "");
        assert_eq!(card_safe_text("Gold 2,345.10 +1.2%"), "Gold 2,345.10 +1.2%");
        assert_eq!(card_safe_text("Rate 2.5"), "Rate 2.5", "a bare decimal stays a number");
    }

    #[test]
    fn a_caption_of_only_a_date_opens_the_card() {
        let only_date = CardText { caption: Some("24 Oct 2026".into()), summary: Some("Q3 close".into()), ..CardText::default() };
        let layout = card_layout(&only_date).unwrap();
        assert_eq!(layout.caption.as_deref(), Some(BLANK_CAPTION));
        assert_eq!(layout.summary.as_deref(), Some("Q3 close"));
        assert_eq!(card_layout(&CardText { summary: Some("x".into()), ..CardText::default() }), None);
        let kept = card_layout(&CardText { caption: Some("Weight".into()), subcaption: Some("81.4 kg today".into()), ..CardText::default() }).unwrap();
        assert_eq!(kept.subcaption.as_deref(), Some("81.4 kg"));
    }

    #[test]
    fn a_lines_card_app_is_its_own_or_none() {
        let none = |_: &str| None::<String>;
        assert_eq!(CardApp::of_settings(none, CARD_APP_OFF), Ok(None));
        let own = |name: &str| match name {
            "card_app_name" => Some("Pill Cards".to_owned()),
            "card_extension_bundle_id" => Some("dev.pill.cards.MessagesExtension".to_owned()),
            "card_team_id" => Some("ABCDE12345".to_owned()),
            _ => None,
        };
        let app = CardApp::of_settings(own, CARD_APP_OFF).unwrap().unwrap();
        assert_eq!((app.app_name.as_str(), app.app_store_id), ("Pill Cards", None));
        // Off or its own, nothing else: no provider's launcher.
        let another = |name: &str| (name == "card_app").then(|| "launcher".to_owned());
        assert_eq!(CardApp::of_settings(another, CARD_APP_OFF), Err("card_app \"launcher\" is not one of off or custom".into()));
        let half = |name: &str| (name == "card_team_id").then(|| "ABCDE12345".to_owned());
        assert!(CardApp::of_settings(half, CARD_APP_OFF).unwrap_err().contains("bundle id"));
        let lower = |name: &str| if name == "card_team_id" { Some("abcde12345".to_owned()) } else { own(name) };
        assert!(CardApp::of_settings(lower, CARD_APP_OFF).unwrap_err().contains("Team ID"));
        let off = |name: &str| if name == "card_app" { Some("off".to_owned()) } else { own(name) };
        assert_eq!(CardApp::of_settings(off, CARD_APP_OFF), Ok(None), "off wins over a named app");
    }
}
