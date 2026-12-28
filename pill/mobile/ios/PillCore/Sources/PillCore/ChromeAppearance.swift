// The theme the app's own chrome wears (the status bar, the window behind the web view), as the page last gave it and as
// it is kept for the next cold launch. Free of UIKit, so it is tested on any platform; `MainViewController` paints it.

import Foundation

/// A color as the page says it: `#RRGGBB`, exactly.
public struct HexColor: Equatable, Sendable {
    public let hex: String
    public let red: UInt8
    public let green: UInt8
    public let blue: UInt8

    /// Nil for anything but `#` and six hex digits: a short form, a name, an alpha, a space.
    public init?(_ text: String?) {
        guard let text else { return nil }
        let bytes = Array(text.utf8)
        guard bytes.count == 7, bytes[0] == UInt8(ascii: "#") else { return nil }
        var value: UInt32 = 0
        for byte in bytes.dropFirst() {
            guard let digit = HexColor.digit(byte) else { return nil }
            value = value << 4 | digit
        }
        hex = text
        red = UInt8(value >> 16 & 0xFF)
        green = UInt8(value >> 8 & 0xFF)
        blue = UInt8(value & 0xFF)
    }

    private static func digit(_ byte: UInt8) -> UInt32? {
        switch byte {
        case UInt8(ascii: "0")...UInt8(ascii: "9"): return UInt32(byte - UInt8(ascii: "0"))
        case UInt8(ascii: "a")...UInt8(ascii: "f"): return UInt32(byte - UInt8(ascii: "a")) + 10
        case UInt8(ascii: "A")...UInt8(ascii: "F"): return UInt32(byte - UInt8(ascii: "A")) + 10
        default: return nil
        }
    }
}

/// What `PillNative.setAppearance` says.
public struct ChromeAppearance: Equatable, Sendable {
    /// Where it is kept in `UserDefaults`, as Android keeps it in its preferences.
    public static let key = "pill.appearance"
    /// Pill's own Dark, until the page has ever said.
    public static let pillDefault = ChromeAppearance(mode: "ink", followsSystem: false)!

    /// `ink` (Dark) or `paper` (Light).
    public let mode: String
    /// The page is on System: the chrome turns with the device.
    public let followsSystem: Bool
    /// The palette's ground in Dark and in Light; nil, Pill Default's.
    public let inkGround: HexColor?
    public let paperGround: HexColor?

    public var isLight: Bool { mode == "paper" }

    /// Nil for a mode there is not. `ground` is the page's now, in `mode`: a page that says it alone leaves the other
    /// mode Pill Default's. A color of any other shape is no color.
    public init?(mode: String?, followsSystem: Bool, ground: String? = nil, inkGround: String? = nil, paperGround: String? = nil) {
        guard let mode, mode == "ink" || mode == "paper" else { return nil }
        let now = HexColor(ground)
        self.mode = mode
        self.followsSystem = followsSystem
        self.inkGround = (mode == "ink" ? now : nil) ?? HexColor(inkGround)
        self.paperGround = (mode == "paper" ? now : nil) ?? HexColor(paperGround)
    }

    /// The palette's ground in Light or in Dark; nil, Pill Default's.
    public func ground(light: Bool) -> HexColor? { light ? paperGround : inkGround }

    /// As it is kept: a ground that is Pill Default's is not there, so nothing of an earlier palette is left.
    public var saved: [String: Any] {
        var out: [String: Any] = ["mode": mode, "followsSystem": followsSystem]
        if let inkGround { out["inkGround"] = inkGround.hex }
        if let paperGround { out["paperGround"] = paperGround.hex }
        return out
    }

    /// What was kept, by this app or one from before the grounds; Pill's Dark for nothing, or nothing readable.
    public init(saved: [String: Any]?) {
        self = ChromeAppearance(
            mode: saved?["mode"] as? String,
            followsSystem: saved?["followsSystem"] as? Bool ?? false,
            inkGround: saved?["inkGround"] as? String,
            paperGround: saved?["paperGround"] as? String
        ) ?? .pillDefault
    }
}
