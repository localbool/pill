// The widgets' colors and type (wiki `ux/widgets` §1 and §3), compiled into the widget extension and, for the DEBUG
// preview gallery, into the app. Pill's Dark (`#121311`) and Light (`#F4F4F1`), by the device's appearance; on a clear
// or tinted Home Screen (`accented`) and the Lock Screen (`vibrant`) the system draws the colors, so these are only
// the shapes' inks there. No status color, no mid-dot, no orange outside the mark, no shadow, no gradient.

import CoreText
import SwiftUI
import UIKit

/// How the system renders the widget: in full color, tinted (a clear or tinted Home Screen), or the Lock Screen's.
enum PillRendering {
    case fullColor, accented, vibrant
}

extension Color {
    init(pillHex hex: UInt32, opacity: Double = 1) {
        self.init(.sRGB, red: Double((hex >> 16) & 0xff) / 255, green: Double((hex >> 8) & 0xff) / 255, blue: Double(hex & 0xff) / 255, opacity: opacity)
    }
}

struct PillPalette {
    let ground: Color
    let text: Color
    let second: Color
    /// Lanes, chips and the capsule's Type half.
    let lane: Color
    /// A lane at rest (quiet).
    let laneRest: Color
    /// Hairlines in Inbox lists: the text at 10%.
    let hairline: Color
    let dictateFill: Color
    let dictateGlyph: Color
    let typeFill: Color
    let typeGlyph: Color

    static let dark = PillPalette(
        ground: Color(pillHex: 0x121311), text: Color(pillHex: 0xF4F4F1), second: Color(pillHex: 0x9FA197),
        lane: Color(pillHex: 0x2A2B27), laneRest: Color(pillHex: 0x1D1E1B), hairline: Color(pillHex: 0xF4F4F1, opacity: 0.1),
        dictateFill: Color(pillHex: 0xF4F4F1), dictateGlyph: Color(pillHex: 0x121311),
        typeFill: Color(pillHex: 0x2A2B27), typeGlyph: Color(pillHex: 0xF4F4F1)
    )

    static let light = PillPalette(
        ground: Color(pillHex: 0xF4F4F1), text: Color(pillHex: 0x121311), second: Color(pillHex: 0x5A5C54),
        lane: Color(pillHex: 0xE7E7E2), laneRest: Color(pillHex: 0xEDEDEA), hairline: Color(pillHex: 0x121311, opacity: 0.1),
        dictateFill: Color(pillHex: 0x121311), dictateGlyph: Color(pillHex: 0xF4F4F1),
        typeFill: Color(pillHex: 0xE7E7E2), typeGlyph: Color(pillHex: 0x121311)
    )

    /// The system's own rendering (tinted Home Screen, Lock Screen): one ink at 96% and 78%, fills at 17%.
    static let system = PillPalette(
        ground: .clear, text: Color.white.opacity(0.96), second: Color.white.opacity(0.78),
        lane: Color.white.opacity(0.17), laneRest: Color.white.opacity(0.10), hairline: Color.white.opacity(0.10),
        dictateFill: Color.white.opacity(0.96), dictateGlyph: Color.white,
        typeFill: Color.white.opacity(0.17), typeGlyph: Color.white.opacity(0.96)
    )

    /// The locked look's bars (the App lock is on): on the ground, in the lane fill; on a lane, the second ink faint.
    var barOnGround: Color { lane }
    var barOnLane: Color { second.opacity(0.35) }

    static func of(_ scheme: ColorScheme, _ rendering: PillRendering) -> PillPalette {
        if rendering != .fullColor { return .system }
        return scheme == .dark ? .dark : .light
    }
}

/// Instrument Sans at an exact weight on its `wght` axis (400 to 700), at a fixed size (widgets never scale with the
/// text size setting), tracked in em; the system's sans when the font is not there.
enum PillFont {
    static let family = "Instrument Sans"
    /// The `wght` variation axis tag.
    private static let weightAxis = 0x7767_6874

    private static var postScriptName: String? = {
        UIFont.fontNames(forFamilyName: family).first
    }()

    private static var cache: [String: Font] = [:]
    private static let lock = NSLock()

    static func font(_ size: CGFloat, _ weight: Int) -> Font {
        let key = "\(size)/\(weight)"
        lock.lock()
        defer { lock.unlock() }
        if let f = cache[key] { return f }
        let font: Font
        if let name = postScriptName {
            let attributes: [String: Any] = [
                kCTFontNameAttribute as String: name,
                kCTFontVariationAttribute as String: [NSNumber(value: weightAxis): NSNumber(value: weight)],
            ]
            let descriptor = CTFontDescriptorCreateWithAttributes(attributes as CFDictionary)
            font = Font(CTFontCreateWithFontDescriptor(descriptor, size, nil))
        } else {
            font = .system(size: size, weight: systemWeight(weight))
        }
        cache[key] = font
        return font
    }

    private static func systemWeight(_ w: Int) -> Font.Weight {
        switch w {
        case ..<450: return .regular
        case ..<550: return .medium
        case ..<650: return .semibold
        default: return .bold
        }
    }

    /// One line of Instrument Sans as drawn: its hhea ascender 970 and descender 250 on 1000 units, 1.22 x the size.
    static func line(_ size: CGFloat) -> CGFloat { size * 1.22 }

    /// The height of its capitals and figures (OS/2 cap height 720 on 1000).
    static func capHeight(_ size: CGFloat) -> CGFloat { size * 0.72 }

    /// Registers the bundled font where Info.plist does not (the app's DEBUG preview). Safe to call more than once.
    static func registerBundled() {
        guard UIFont.fontNames(forFamilyName: family).isEmpty,
              let url = Bundle.main.url(forResource: "InstrumentSans-Variable", withExtension: "ttf") else { return }
        CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil)
        lock.lock()
        postScriptName = UIFont.fontNames(forFamilyName: family).first
        cache.removeAll()
        lock.unlock()
    }
}

extension View {
    /// A line of the widgets' type: Instrument Sans, size, weight, tracking in em and line height.
    func pillType(_ size: CGFloat, _ weight: Int, tracking: CGFloat = 0, line: CGFloat? = nil) -> some View {
        self
            .font(PillFont.font(size, weight))
            .tracking(size * tracking)
            .lineSpacing(max(0, (line ?? size) - PillFont.line(size)))
    }
}

/// The widgets' measures (wiki §4).
enum PillMetrics {
    static let inset: CGFloat = 16
    static let headGap: CGFloat = 10
    static let cornerMark = CGSize(width: 17.3, height: 24)
}
