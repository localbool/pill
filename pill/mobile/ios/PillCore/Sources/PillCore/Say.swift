// Words in the phone's language. Every word the app and its extensions say of their own is in one table,
// `ios/Localization/<language>.lproj/Localizable.strings`, which each target carries (`project.yml`): `NSLocalizedString`
// looks it up in whichever bundle runs. The key is the English itself (a dotted name where the English alone would not say
// what it is), so with no table, as in this package's tests, a word is its English.
//
// Android's is `Say.kt`, rule for rule.

import Foundation

public enum Say {
    /// `text` with each `%@` (or `%1$@`) replaced, one space between a Chinese character and a Latin one or a digit. The
    /// Chinese tables hold no space beside a placeholder: whether one belongs there depends on what is put in
    /// (`到发布检查`, but `到 Pill`), so it is added here, as the web client's `t()` does (wiki
    /// `architecture/i18n-chinese-localization/glossary` §6). English is left as it is written.
    public static func fill(_ text: String, _ values: String...) -> String {
        var out = ""
        var next = 0
        var rest = Substring(text)
        var filled = false
        while let hit = rest.range(of: "%([0-9]+\\$)?@", options: .regularExpression) {
            append(rest[..<hit.lowerBound], to: &out, beside: filled)
            let index: Int
            if let named = Int(rest[hit].dropFirst().prefix { $0.isNumber }) {
                index = named - 1
            } else {
                index = next
                next += 1
            }
            append(Substring(values.indices.contains(index) ? values[index] : ""), to: &out, beside: true)
            filled = true
            rest = rest[hit.upperBound...]
        }
        append(rest, to: &out, beside: filled)
        return out
    }

    /// The Assistant as shown: the name it was given, or the word for it where the app wrote its default (in English).
    public static func assistant(_ name: String) -> String {
        name == ShareTargets.defaultAssistantName ? NSLocalizedString("Assistant", comment: "What the Assistant is called until it has a name of its own") : name
    }

    /// Between names on one line, as `project, role`.
    public static var separator: String { NSLocalizedString("name.separator", value: ", ", comment: "Between names on one line") }

    private static func append(_ part: Substring, to out: inout String, beside value: Bool) {
        if value, let before = out.unicodeScalars.last(where: { !isBidi($0) }), let first = part.unicodeScalars.first(where: { !isBidi($0) }),
           (isHan(before) && isLatin(first)) || (isLatin(before) && isHan(first)) {
            out += " "
        }
        out += part
    }

    /// A Chinese character: never its punctuation, which carries its own space.
    static func isHan(_ c: Unicode.Scalar) -> Bool {
        (0x3400...0x9FFF).contains(c.value) || (0xF900...0xFAFF).contains(c.value) || (0x20000...0x3FFFF).contains(c.value)
    }

    /// A letter or a digit beside which Chinese takes a space; `+` ends a count (`999+`).
    private static func isLatin(_ c: Unicode.Scalar) -> Bool {
        if c == "+" { return true }
        let wide = (0x2E80...0xA4CF).contains(c.value) || (0xAC00...0xD7A3).contains(c.value) || (0xF900...0xFAFF).contains(c.value) || (0xFF00...0xFF60).contains(c.value) || c.value >= 0x20000
        return !wide && CharacterSet.alphanumerics.contains(c)
    }

    /// The marks that hold a name's direction: looked through.
    private static func isBidi(_ c: Unicode.Scalar) -> Bool {
        (0x2066...0x2069).contains(c.value) || c.value == 0x200E || c.value == 0x200F
    }
}
