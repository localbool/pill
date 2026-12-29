// The widgets' words and numbers (wiki `ux/widgets` §3): the app's one short clock (`shortAgo` in the web app's
// `shell/threadOrder.ts`, ported rule for rule: whole units past, never rounded up) and a count's text and size, which
// steps down as its digits grow. The vectors' `shortAgo` and `countSize` pin both.

import Foundation

public enum WidgetShortAgo {
    static let minute: Double = 60_000
    static let hour = 60 * minute
    static let day = 24 * hour

    /// `now`, `12m`, `3h`, `2d`, `3w`, `4mo`, `1y`, in the phone's language; "" when the time is not known.
    public static func string(at: Double?, now: Double) -> String {
        guard let at, at.isFinite, at > 0, now.isFinite else { return "" }
        let ms = max(0, now - at)
        func whole(_ unit: Double, _ words: String) -> String { Say.fill(words, String(Int((ms / unit).rounded(.down)))) }
        if ms < minute { return NSLocalizedString("ago.now", value: "now", comment: "Under a minute") }
        if ms < hour { return whole(minute, NSLocalizedString("ago.minutes", value: "%@m", comment: "A time, short: 12m")) }
        if ms < day { return whole(hour, NSLocalizedString("ago.hours", value: "%@h", comment: "A time, short: 3h")) }
        if ms < 7 * day { return whole(day, NSLocalizedString("ago.days", value: "%@d", comment: "A time, short: 2d")) }
        if ms < 30 * day { return whole(7 * day, NSLocalizedString("ago.weeks", value: "%@w", comment: "A time, short: 3w")) }
        if ms < 365 * day { return whole(30 * day, NSLocalizedString("ago.months", value: "%@mo", comment: "A time, short: 4mo")) }
        return whole(365 * day, NSLocalizedString("ago.years", value: "%@y", comment: "A time, short: 1y"))
    }
}

public enum WidgetCount {
    /// Where a count is drawn: its size table (iOS uses small, medium and large; Android's bars and 2x1 use bar).
    public enum Family: String, CaseIterable {
        case small, medium, large, bar
    }

    /// The count as drawn: over 999, `999+`.
    public static func text(_ n: Int) -> String {
        n > 999 ? "999+" : String(max(0, n))
    }

    /// The count's point size for its digits (1, 2, 3; `999+` counts as 3).
    public static func size(_ family: Family, _ n: Int) -> Double {
        let digits = min(3, max(1, text(n).filter(\.isNumber).count))
        let table: [Double]
        switch family {
        case .small: table = [44, 36, 32]
        case .medium: table = [56, 56, 40]
        case .large: table = [56, 56, 44]
        case .bar: table = [40, 40, 32]
        }
        return table[digits - 1]
    }

    /// The Lock Screen circular's count size.
    public static let circularSize: Double = 27
}

public enum WidgetWords {
    /// `project, role` as the meta line writes it: commas only (the language's own), never a mid-dot; blank parts left out.
    public static func meta(_ parts: String?...) -> String {
        parts.compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }.joined(separator: Say.separator)
    }

    /// A project's letter when it has no glyph: the first character of its name, upper case, or `?`.
    public static func initial(_ name: String?) -> String {
        guard let first = name?.trimmingCharacters(in: .whitespacesAndNewlines).first else { return "?" }
        return String(first).uppercased()
    }

    /// The asset name of a glyph (`code` → `GlyphCode`), or nil for no glyph.
    public static func glyphAsset(_ name: String?) -> String? {
        guard let name, WidgetSnapshot.glyphNames.contains(name) else { return nil }
        return "Glyph" + name.prefix(1).uppercased() + name.dropFirst()
    }
}
