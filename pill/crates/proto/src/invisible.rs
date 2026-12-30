//! The characters no name, file name or preview keeps: one set, so the
//! checks that share it never drift ([`crate::preview_of`],
//! [`crate::wiki_asset_filename`], [`crate::wiki_asset_words`],
//! [`crate::check_sandbox_provider_name`]).
//!
//! Narrower than [`crate::is_invisible`], which also drops marks that show
//! or shape text: the prepended Arabic, Syriac and Kaithi signs, the
//! variation selectors emoji and CJK names are written with, the Egyptian
//! hieroglyph controls. A test holds this set inside that one.

/// Whether the zero-width joiner and non-joiner count as hidden. They hide
/// nothing, and hold emoji sequences and Persian or Indic words together,
/// but two file names that differ by one read alike.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Joiners {
    /// Ordinary text: they pass.
    Allowed,
    /// Hidden like the rest.
    Refused,
}

/// A character that shows nothing or turns text around: zero-width spaces
/// and marks, the soft hyphen, bidirectional marks, overrides and isolates,
/// the word joiner, invisible operators and the deprecated format controls,
/// the Arabic letter mark, the Mongolian vowel separator, the byte order
/// mark, interlinear annotation marks, tag characters (text hidden in plain
/// sight), and the fillers that draw as blank or not at all (the combining
/// grapheme joiner, Hangul fillers, Khmer inherent vowels, shorthand and
/// musical format controls), with the code points Unicode keeps for more of
/// these: assigned to nothing, they are drawn as nothing already. Controls
/// and line or paragraph separators are not in it: a check that refuses
/// them says so itself.
pub(crate) fn hidden(c: char, joiners: Joiners) -> bool {
    match c {
        '\u{200C}' | '\u{200D}' => joiners == Joiners::Refused,
        _ => matches!(
            c,
            '\u{00AD}'
                | '\u{034F}'
                | '\u{061C}'
                | '\u{115F}'..='\u{1160}'
                | '\u{17B4}'..='\u{17B5}'
                | '\u{180E}'
                | '\u{200B}'
                | '\u{200E}'..='\u{200F}'
                | '\u{202A}'..='\u{202E}'
                | '\u{2060}'..='\u{206F}'
                | '\u{3164}'
                | '\u{FEFF}'
                | '\u{FFA0}'
                | '\u{FFF0}'..='\u{FFFB}'
                | '\u{1BCA0}'..='\u{1BCA3}'
                | '\u{1D173}'..='\u{1D17A}'
                | '\u{E0000}'..='\u{E00FF}'
                | '\u{E01F0}'..='\u{E0FFF}'
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The two differ by the joiners alone, and hold nothing
    /// [`crate::is_invisible`] does not.
    #[test]
    fn the_set_is_one_but_for_the_joiners_and_inside_is_invisible() {
        let of = |joiners| (char::MIN..=char::MAX).filter(|c| hidden(*c, joiners)).collect::<Vec<_>>();
        let (allowed, refused) = (of(Joiners::Allowed), of(Joiners::Refused));
        assert_eq!(refused.iter().filter(|c| !allowed.contains(c)).collect::<Vec<_>>(), [&'\u{200C}', &'\u{200D}']);
        assert_eq!(refused.len(), allowed.len() + 2);
        for c in refused {
            assert!(crate::is_invisible(c), "U+{:04X}", c as u32);
        }
    }

    /// The code points kept for more default-ignorables are held to their
    /// ends, and what is assigned beside them is not: a variation selector
    /// and the object replacement character pass.
    #[test]
    fn the_reserved_default_ignorables_are_hidden_and_their_neighbours_are_not() {
        for c in ['\u{2065}', '\u{FFF0}', '\u{FFF8}', '\u{E0080}', '\u{E00FF}', '\u{E01F0}', '\u{E0FFF}'] {
            assert!(hidden(c, Joiners::Allowed) && hidden(c, Joiners::Refused), "U+{:04X}", c as u32);
        }
        for c in ['\u{FFEF}', '\u{FFFC}', '\u{FFFD}', '\u{E0100}', '\u{E01EF}', '\u{E1000}'] {
            assert!(!hidden(c, Joiners::Refused), "U+{:04X}", c as u32);
        }
    }

    /// What `is_invisible` holds and this does not, each for a reason: a
    /// character added there is weighed here too.
    #[test]
    fn what_is_invisible_holds_beyond_the_set_is_named() {
        for c in (char::MIN..=char::MAX).filter(|c| crate::is_invisible(*c) && !hidden(*c, Joiners::Refused)) {
            assert!(
                matches!(
                    c,
                    // Prepended marks that show.
                    '\u{0600}'..='\u{0605}' | '\u{06DD}' | '\u{070F}' | '\u{0890}'..='\u{0891}' | '\u{08E2}' | '\u{110BD}' | '\u{110CD}'
                    // Variation selectors: emoji, Mongolian, CJK.
                    | '\u{180B}'..='\u{180D}' | '\u{180F}' | '\u{FE00}'..='\u{FE0F}' | '\u{E0100}'..='\u{E01EF}'
                    // Egyptian hieroglyph format controls.
                    | '\u{13430}'..='\u{1343F}'
                ),
                "U+{:04X}",
                c as u32
            );
        }
    }
}
