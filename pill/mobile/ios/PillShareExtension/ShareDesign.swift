// The share sheet's look (waves/active #41744 sections 4 to 6): Pill's Ink (Dark) and Paper (Light) tone steps, Instrument
// Sans at exact weights that follows Dynamic Type, Glossy Buddy and the app's own glyphs (`Assets.xcassets`, written by
// `scripts/gen-share-assets.mjs`), and the one overlay shadow. No borders, hairlines, gradients or glass; the only
// orange is Glossy Buddy's own.
//
// The extension reads its drawings and font from its own bundle. The app's Debug-only visual preview reads them from the
// extension it embeds (`PlugIns/PillShareExtension.appex`), so the app carries no second copy of either: in Release
// none of this is compiled into the app at all.

#if DEBUG || PILL_SHARE_EXTENSION
import CoreText
import SwiftUI
import UIKit

/// The sheet's tones by role, Dark and Light by the trait collection.
enum ShareTone {
    /// The sheet itself.
    static let sheet = dynamic(dark: 0x121311, light: 0xF4F4F1)
    /// Tiles and the note.
    static let items = dynamic(dark: 0x1D1E1B, light: 0xFFFFFF)
    /// Places, the close circle, tokens, and Save while saving.
    static let control = dynamic(dark: 0x2A2B27, light: 0xE7E7E2)
    /// The place chosen, Save, and Close on a message.
    static let strong = dynamic(dark: 0xF4F4F1, light: 0x121311)
    static let onStrong = dynamic(dark: 0x121311, light: 0xF4F4F1)
    static let onStrongSecond = dynamic(dark: 0x5A5C54, light: 0x9FA197)
    static let text = dynamic(dark: 0xF4F4F1, light: 0x121311)
    static let second = dynamic(dark: 0x9FA197, light: 0x5A5C54)
    /// The text colour at 20%.
    static let grabber = dynamic(dark: 0xF4F4F1, light: 0x121311, alpha: 0.2)
    /// The Saved pill: opaque, on the app itself. Paper in Light (a white pill vanished on a white page).
    static let savedPill = dynamic(dark: 0x2A2B27, light: 0xF4F4F1)
    /// Pill's own scrim on iPhone (spec rev 4, section 7.2): black 48% Dark, 20% Light, over the whole screen.
    static let scrim = dynamic(dark: 0x000000, light: 0x000000, alpha: 0.48, lightAlpha: 0.20)
    /// A letter tile: the text colour at 10% (Light 8%); chosen, on-strong at 10% (Light 14%).
    static let letterTile = dynamic(dark: 0xF4F4F1, light: 0x121311, alpha: 0.10, lightAlpha: 0.08)
    static let letterTileChosen = dynamic(dark: 0x121311, light: 0xF4F4F1, alpha: 0.10, lightAlpha: 0.14)
    /// The overlay shadow (the sheet and the pill only): y 8, blur 28; black 36% Dark, `#121311` 16% Light.
    static let shadow = dynamic(dark: 0x000000, light: 0x121311, alpha: 0.36, lightAlpha: 0.16)
    /// The Saved pill's second, tighter shadow: y 2, blur 6; black 30% Dark, `#121311` 10% Light.
    static let tightShadow = dynamic(dark: 0x000000, light: 0x121311, alpha: 0.30, lightAlpha: 0.10)

    private static func dynamic(dark: UInt32, light: UInt32, alpha: CGFloat = 1, lightAlpha: CGFloat? = nil) -> Color {
        Color(UIColor { traits in
            traits.userInterfaceStyle == .light ? rgb(light, lightAlpha ?? alpha) : rgb(dark, alpha)
        })
    }

    private static func rgb(_ hex: UInt32, _ alpha: CGFloat) -> UIColor {
        UIColor(
            red: CGFloat((hex >> 16) & 0xFF) / 255,
            green: CGFloat((hex >> 8) & 0xFF) / 255,
            blue: CGFloat(hex & 0xFF) / 255,
            alpha: alpha
        )
    }
}

extension View {
    /// The overlay shadow: y 8, blur 28 (a radius of 14).
    func shareOverlayShadow() -> some View {
        shadow(color: ShareTone.shadow, radius: 14, x: 0, y: 8)
    }

    /// The Saved pill's tighter second shadow: y 2, blur 6 (a radius of 3).
    func shareTightShadow() -> some View {
        shadow(color: ShareTone.tightShadow, radius: 3, x: 0, y: 2)
    }
}

/// Where the drawings and the font are: the extension's own bundle, or (the app's Debug preview) the extension it embeds.
enum ShareBundle {
    static let current: Bundle = {
        #if PILL_SHARE_EXTENSION
        return Bundle.main
        #else
        if let url = Bundle.main.builtInPlugInsURL?.appendingPathComponent("PillShareExtension.appex"), let bundle = Bundle(url: url) {
            return bundle
        }
        return Bundle.main
        #endif
    }()
}

/// One of the app's glyphs at its box, tinted (a template image set: the sprite's 24-unit drawing, scaled).
struct ShareGlyph: View {
    let asset: String
    let size: CGFloat
    let color: Color

    var body: some View {
        Image(asset, bundle: ShareBundle.current)
            .renderingMode(.template)
            .resizable()
            .interpolation(.high)
            .scaledToFit()
            .frame(width: size, height: size)
            .foregroundColor(color)
            .accessibilityHidden(true)
    }
}

/// Glossy Buddy as supplied, never redrawn, nothing behind it: the small cut (header, Saved pill) or the full one.
struct ShareBuddy: View {
    enum Cut { case small, full }
    let cut: Cut
    let height: CGFloat

    var body: some View {
        Image(cut == .small ? ShareArt.buddySmall : ShareArt.buddyFull, bundle: ShareBundle.current)
            .renderingMode(.original)
            .resizable()
            .interpolation(.high)
            .scaledToFit()
            // The view boxes' own proportions: 360 x 500 (small), 330 x 466 (full).
            .frame(width: height * (cut == .small ? 360.0 / 500.0 : 330.0 / 466.0), height: height)
            .accessibilityHidden(true)
    }
}

/// A line of the sheet's type (section 5): size and line in pt at the default text size, the weight on Instrument Sans'
/// `wght` axis, the text style it scales with, tracking in pt.
struct ShareType {
    let size: CGFloat
    let line: CGFloat
    let weight: Int
    let style: UIFont.TextStyle
    var tracking: CGFloat = 0
    var tabular = false
    /// Held at its size whatever the text size (the letter in its fixed 20 pt tile).
    var fixed = false

    static let title = ShareType(size: 17, line: 22, weight: 600, style: .headline, tracking: -0.2)
    static let count = ShareType(size: 15, line: 20, weight: 500, style: .subheadline)
    static let tileName = ShareType(size: 15, line: 20, weight: 600, style: .subheadline)
    static let tileFact = ShareType(size: 13, line: 16, weight: 500, style: .footnote, tabular: true)
    static let oneName = ShareType(size: 16, line: 21, weight: 600, style: .callout)
    static let note = ShareType(size: 16, line: 22, weight: 400, style: .callout)
    static let place = ShareType(size: 15, line: 20, weight: 500, style: .subheadline)
    static let save = ShareType(size: 17, line: 22, weight: 600, style: .headline, tracking: -0.2)
    static let saveSecond = ShareType(size: 17, line: 22, weight: 500, style: .headline, tracking: -0.2)
    static let token = ShareType(size: 13, line: 16, weight: 500, style: .footnote)
    static let tokenValue = ShareType(size: 13, line: 16, weight: 600, style: .footnote, tabular: true)
    static let saved = ShareType(size: 15, line: 20, weight: 600, style: .subheadline)
    static let savedSecond = ShareType(size: 15, line: 20, weight: 500, style: .subheadline)
    static let messageTitle = ShareType(size: 22, line: 26, weight: 600, style: .title2, tracking: -0.4)
    static let messageLine = ShareType(size: 15, line: 21, weight: 400, style: .subheadline)
    static let letter = ShareType(size: 12, line: 16, weight: 600, style: .caption1, fixed: true)
    /// A project's name in the list (section 13.D).
    static let row = ShareType(size: 16, line: 22, weight: 500, style: .callout)

    /// The font at this text size (Instrument Sans; the system's sans only when the font cannot be had).
    func uiFont(_ category: UIContentSizeCategory) -> UIFont {
        ShareFont.font(self, category: category)
    }

    /// The line's height at this text size.
    func lineHeight(_ category: UIContentSizeCategory) -> CGFloat {
        fixed ? line : UIFontMetrics(forTextStyle: style).scaledValue(for: line, compatibleWith: ShareFont.traits(category))
    }
}

/// Instrument Sans at an exact weight on its `wght` axis, scaled for Dynamic Type, cached.
enum ShareFont {
    static let family = "Instrument Sans"
    /// The `wght` variation axis tag.
    private static let weightAxis = 0x7767_6874

    private static let lock = NSLock()
    private static var cache: [String: UIFont] = [:]
    private static var postScriptName: String?
    private static var looked = false

    /// The font's name once it is registered: by Info.plist in the extension, from the embedded extension in the app's
    /// Debug preview.
    private static func name() -> String? {
        if looked { return postScriptName }
        looked = true
        if UIFont.fontNames(forFamilyName: family).isEmpty,
           let url = ShareBundle.current.url(forResource: "InstrumentSans-Variable", withExtension: "ttf") {
            CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil)
        }
        postScriptName = UIFont.fontNames(forFamilyName: family).first
        return postScriptName
    }

    static func traits(_ category: UIContentSizeCategory) -> UITraitCollection {
        UITraitCollection(preferredContentSizeCategory: category)
    }

    static func font(_ type: ShareType, category: UIContentSizeCategory) -> UIFont {
        let key = "\(type.size)/\(type.weight)/\(type.style.rawValue)/\(type.tabular)/\(type.fixed)/\(category.rawValue)"
        lock.lock()
        defer { lock.unlock() }
        if let font = cache[key] { return font }
        let size = type.fixed ? type.size : UIFontMetrics(forTextStyle: type.style).scaledValue(for: type.size, compatibleWith: traits(category))
        var font: UIFont
        if let name = name() {
            var attributes: [String: Any] = [
                kCTFontNameAttribute as String: name,
                kCTFontVariationAttribute as String: [NSNumber(value: weightAxis): NSNumber(value: type.weight)],
            ]
            if type.tabular {
                attributes[kCTFontFeatureSettingsAttribute as String] = [[
                    kCTFontOpenTypeFeatureTag as String: "tnum",
                    kCTFontOpenTypeFeatureValue as String: 1,
                ]]
            }
            let descriptor = CTFontDescriptorCreateWithAttributes(attributes as CFDictionary)
            font = CTFontCreateWithFontDescriptor(descriptor, size, nil) as UIFont
        } else {
            font = UIFont.systemFont(ofSize: size, weight: systemWeight(type.weight))
            if type.tabular { font = UIFont.monospacedDigitSystemFont(ofSize: size, weight: systemWeight(type.weight)) }
        }
        cache[key] = font
        return font
    }

    private static func systemWeight(_ w: Int) -> UIFont.Weight {
        switch w {
        case ..<450: return .regular
        case ..<550: return .medium
        default: return .semibold
        }
    }
}

extension ContentSizeCategory {
    /// UIKit's name for the same text size.
    var uiCategory: UIContentSizeCategory {
        switch self {
        case .extraSmall: return .extraSmall
        case .small: return .small
        case .medium: return .medium
        case .large: return .large
        case .extraLarge: return .extraLarge
        case .extraExtraLarge: return .extraExtraLarge
        case .extraExtraExtraLarge: return .extraExtraExtraLarge
        case .accessibilityMedium: return .accessibilityMedium
        case .accessibilityLarge: return .accessibilityLarge
        case .accessibilityExtraLarge: return .accessibilityExtraLarge
        case .accessibilityExtraExtraLarge: return .accessibilityExtraExtraLarge
        case .accessibilityExtraExtraExtraLarge: return .accessibilityExtraExtraExtraLarge
        @unknown default: return .large
        }
    }
}

/// Sets a view's text in one of the sheet's types at the environment's text size.
struct ShareTypeModifier: ViewModifier {
    let type: ShareType
    @Environment(\.sizeCategory) private var sizeCategory

    func body(content: Content) -> some View {
        let category = sizeCategory.uiCategory
        let font = type.uiFont(category)
        content
            .font(Font(font as CTFont))
            .tracking(type.tracking)
            .lineSpacing(max(0, type.lineHeight(category) - font.lineHeight))
    }
}

extension View {
    func shareType(_ type: ShareType) -> some View {
        modifier(ShareTypeModifier(type: type))
    }
}

extension Text {
    /// A run of text in one of the sheet's types, to join with another (`Save draft` + ` in <place>`).
    func shareRun(_ type: ShareType, _ category: ContentSizeCategory, _ color: Color) -> Text {
        font(Font(type.uiFont(category.uiCategory) as CTFont)).tracking(type.tracking).foregroundColor(color)
    }
}

/// The width a line of text takes in a type, to size a tile to its words (at most a cap) before it is laid out.
func shareTextWidth(_ text: String, _ type: ShareType, _ category: ContentSizeCategory) -> CGFloat {
    let font = type.uiFont(category.uiCategory)
    let width = (text as NSString).size(withAttributes: [.font: font, .kern: type.tracking]).width
    return ceil(width)
}

/// The sheet's ground: top corners 28 (continuous), square at the foot, drawn on iOS 16.0 without
/// `UnevenRoundedRectangle`: a rounded rectangle carried 28 past the bottom edge, so its lower corners are never seen.
struct ShareSheetGround: View {
    var body: some View {
        RoundedRectangle(cornerRadius: 28, style: .continuous)
            .fill(ShareTone.sheet)
            .padding(.bottom, -28)
            .shareOverlayShadow()
            .ignoresSafeArea(edges: .bottom)
    }
}

/// The grabber: 36 x 5, corner 2.5, the text colour at 20%, 8 from the top.
struct ShareGrabber: View {
    var body: some View {
        RoundedRectangle(cornerRadius: 2.5, style: .continuous)
            .fill(ShareTone.grabber)
            .frame(width: 36, height: 5)
            .padding(.top, 8)
            .accessibilityHidden(true)
    }
}

/// A capsule button's press: 86% while held.
struct SharePressStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.opacity(configuration.isPressed ? 0.86 : 1)
    }
}
#endif
