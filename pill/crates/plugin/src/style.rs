//! How the agent writes on a channel: a style, `{preset, instructions?}`.
//! The presets' texts live here, in the hub, versioned and general; the
//! record keeps only the preset's name and a member's own instructions.
//!
//! - `texting`: several short messages, casual, with a personality, the way
//!   people text each other.
//! - `casual`: casual, one message.
//! - `direct`: as in a thread, complete and direct, one message.
//! - `custom`: the member's own instructions, e.g. how a voice connector
//!   should speak.
//!
//! All four are offered on every channel: pill.dev does not sort channels
//! into text or voice, and does not hide or refuse a preset by what a
//! plugin sends. The built-ins are written for text.
//!
//! Which style holds: a contact's override, then the channel's, then
//! `texting`, the default for every channel no one has set a style on.
//! The shape of a reply is the hub's to keep, not the prompt's
//! alone: [`shape`] makes one message of several for every preset but
//! `texting`, and caps `texting` by the plugin's limits.

use serde::{Deserialize, Serialize};

use crate::manifest::{Manifest, PartKind};

/// The presets' texts' version. A change to a text is a new version.
pub const PRESETS_VERSION: u32 = 1;
/// The most messages one `texting` reply is sent as.
pub const TEXTING_MOST: usize = 6;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Preset {
    #[default]
    Texting,
    Casual,
    Direct,
    Custom,
}

impl Preset {
    pub fn as_str(self) -> &'static str {
        match self {
            Preset::Texting => "texting",
            Preset::Casual => "casual",
            Preset::Direct => "direct",
            Preset::Custom => "custom",
        }
    }

}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Style {
    pub preset: Preset,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub instructions: Option<String>,
}

impl Style {
    pub fn preset(preset: Preset) -> Style {
        Style { preset, instructions: None }
    }

    pub fn custom(instructions: impl Into<String>) -> Style {
        Style { preset: Preset::Custom, instructions: Some(instructions.into()) }
    }
}

/// The preset's own words, as the agent is given them.
pub fn preset_text(preset: Preset) -> &'static str {
    match preset {
        Preset::Texting => {
            "Write the way people text each other. Break what you say into a few short messages, one thought each, \
             in the order you would send them. Be casual and a little informal, with some personality; plain words, \
             no headings, lists or Markdown. Say the important thing first. Pass the reply tool a list of messages."
        }
        Preset::Casual => "Write casually and a little informally, in plain words with no headings or Markdown, as one message.",
        Preset::Direct => "Write as you would in a thread: complete and direct, as one message.",
        Preset::Custom => "Follow the member's own instructions for how to write or speak on this channel.",
    }
}

/// The presets a channel offers: all four, on every channel.
pub fn presets_for(_manifest: &Manifest) -> Vec<Preset> {
    vec![Preset::Texting, Preset::Casual, Preset::Direct, Preset::Custom]
}

/// Whether a style may be set: any preset on any channel; `custom` with
/// its instructions.
pub fn check(_manifest: &Manifest, style: &Style) -> Result<(), String> {
    if style.preset == Preset::Custom && style.instructions.as_deref().is_none_or(|text| text.trim().is_empty()) {
        return Err("custom needs the instructions".into());
    }
    Ok(())
}

/// The part a reply's words are sent as: text where the plugin sends
/// text, else speech where it speaks. Which it is is the plugin's
/// declaration, not a kind of channel.
pub fn words_part(manifest: &Manifest) -> Option<PartKind> {
    [PartKind::Text, PartKind::Speech].into_iter().find(|kind| manifest.capabilities.send.contains(kind))
}

/// The style that holds: the contact's override, then the channel's, then
/// `texting`.
pub fn effective(contact: Option<&Style>, channel: Option<&Style>) -> Style {
    contact.or(channel).cloned().unwrap_or_default()
}

/// What the agent is told about writing on this channel.
pub fn instructions(style: &Style) -> String {
    let mut text = String::new();
    text.push_str(preset_text(style.preset));
    if let Some(own) = style.instructions.as_deref().filter(|own| !own.trim().is_empty()) {
        text.push_str("\nThe member's own instructions: ");
        text.push_str(own.trim());
    }
    text
}

/// The messages a reply is sent as: one for every preset but `texting`;
/// for `texting`, the ones given, each within the plugin's text length and
/// no more than [`TEXTING_MOST`] (and its rate), the rest joined into the
/// last.
pub fn shape(manifest: &Manifest, style: &Style, messages: &[String]) -> Vec<String> {
    let given: Vec<String> = messages.iter().map(|text| text.trim().to_owned()).filter(|text| !text.is_empty()).collect();
    if given.is_empty() {
        return Vec::new();
    }
    let longest = manifest.capabilities.limits.text_length.map(|most| most as usize);
    if style.preset != Preset::Texting {
        let one = given.join("\n\n");
        return match longest {
            // A text too long for one is cut where the plugin must cut it.
            Some(most) => cut(&one, most),
            None => vec![one],
        };
    }
    let most = manifest.capabilities.limits.per_minute.map_or(TEXTING_MOST, |rate| (rate as usize).clamp(1, TEXTING_MOST));
    let mut out: Vec<String> = Vec::new();
    for text in given {
        if out.len() < most {
            out.push(text);
        } else if let Some(last) = out.last_mut() {
            last.push('\n');
            last.push_str(&text);
        }
    }
    match longest {
        Some(most) => out.into_iter().flat_map(|text| cut(&text, most)).collect(),
        None => out,
    }
}

/// A text cut into pieces of at most `most` characters, at a space where
/// there is one.
fn cut(text: &str, most: usize) -> Vec<String> {
    let most = most.max(1);
    let mut pieces = Vec::new();
    let mut rest: Vec<char> = text.chars().collect();
    while rest.len() > most {
        // A space just past the most is a place to cut too.
        let at = rest[..=most].iter().rposition(|c| c.is_whitespace()).filter(|at| *at > 0).unwrap_or(most);
        pieces.push(rest[..at].iter().collect::<String>().trim_end().to_owned());
        rest = rest[at..].iter().copied().skip_while(|c| c.is_whitespace()).collect();
    }
    if !rest.is_empty() {
        pieces.push(rest.into_iter().collect());
    }
    pieces
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_long_text_is_cut_at_spaces() {
        assert_eq!(cut("one two three", 7), vec!["one two", "three"]);
        assert_eq!(cut("abcdefghij", 4), vec!["abcd", "efgh", "ij"]);
        assert_eq!(cut("short", 50), vec!["short"]);
    }

    #[test]
    fn a_contact_override_wins_then_the_channel_then_texting() {
        let channel = Style::preset(Preset::Direct);
        let contact = Style::preset(Preset::Casual);
        assert_eq!(effective(Some(&contact), Some(&channel)), contact);
        assert_eq!(effective(Some(&contact), None), contact);
        assert_eq!(effective(None, Some(&channel)), channel);
        assert_eq!(effective(None, None), Style::preset(Preset::Texting));
        assert_eq!(Style::default(), Style::preset(Preset::Texting));
    }
}
