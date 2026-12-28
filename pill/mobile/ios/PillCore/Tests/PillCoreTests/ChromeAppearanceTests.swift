import Foundation
import PillCore
import XCTest

final class ChromeAppearanceTests: XCTestCase {
    func testAColorIsAHashAndSixHexDigits() {
        let color = HexColor("#1E1E2e")
        XCTAssertEqual(color?.red, 0x1E)
        XCTAssertEqual(color?.green, 0x1E)
        XCTAssertEqual(color?.blue, 0x2E)
        XCTAssertEqual(color?.hex, "#1E1E2e")
        for bad in [nil, "", "#", "1E1E2E", "#1E1E2", "#1E1E2E0", "#1E1E2EFF", "#1E1E2G", "#+1E1E2", " #1E1E2E", "#1E1E2E\n", "red", "#１E1E2E", "#ééé"] {
            XCTAssertNil(HexColor(bad), bad ?? "nil")
        }
    }

    func testAModeThereIsNotIsRefused() {
        XCTAssertNil(ChromeAppearance(mode: nil, followsSystem: true))
        XCTAssertNil(ChromeAppearance(mode: "dark", followsSystem: false, ground: "#1E1E2E"))
    }

    func testAPalettesTwoGrounds() throws {
        let said = try XCTUnwrap(ChromeAppearance(mode: "ink", followsSystem: true, ground: "#1E1E2E", inkGround: "#1E1E2E", paperGround: "#EFF1F5"))
        XCTAssertEqual(said.ground(light: false)?.hex, "#1E1E2E")
        XCTAssertEqual(said.ground(light: true)?.hex, "#EFF1F5")
    }

    func testAPageThatSaysOnlyItsGroundNowLeavesTheOtherModePillDefaults() throws {
        let dark = try XCTUnwrap(ChromeAppearance(mode: "ink", followsSystem: true, ground: "#1E1E2E"))
        XCTAssertEqual(dark.ground(light: false)?.hex, "#1E1E2E")
        XCTAssertNil(dark.ground(light: true), "a Dark ground never shows in Light")
        let light = try XCTUnwrap(ChromeAppearance(mode: "paper", followsSystem: false, ground: "#EFF1F5"))
        XCTAssertNil(light.ground(light: false))
        XCTAssertEqual(light.ground(light: true)?.hex, "#EFF1F5")
    }

    func testAColorOfAnotherShapeIsNone() throws {
        let said = try XCTUnwrap(ChromeAppearance(mode: "ink", followsSystem: false, ground: "red", inkGround: "#1E1E2E", paperGround: "#FFF"))
        XCTAssertEqual(said.inkGround?.hex, "#1E1E2E")
        XCTAssertNil(said.paperGround)
    }

    func testWhatIsKeptReadsBackTheSameAndPillDefaultLeavesNoGround() throws {
        let palette = try XCTUnwrap(ChromeAppearance(mode: "paper", followsSystem: true, ground: "#EFF1F5", inkGround: "#1E1E2E", paperGround: "#EFF1F5"))
        XCTAssertEqual(ChromeAppearance(saved: palette.saved), palette)
        let reset = try XCTUnwrap(ChromeAppearance(mode: "paper", followsSystem: true))
        XCTAssertEqual(Set(reset.saved.keys), ["mode", "followsSystem"])
        XCTAssertEqual(ChromeAppearance(saved: reset.saved), reset)
    }

    func testNothingKeptOrNothingReadableIsPillsDark() {
        for saved: [String: Any]? in [nil, [:], ["mode": "sepia", "inkGround": "#1E1E2E"], ["mode": 1]] {
            XCTAssertEqual(ChromeAppearance(saved: saved), .pillDefault)
        }
        // As an app from before the grounds kept it.
        XCTAssertEqual(ChromeAppearance(saved: ["mode": "paper", "followsSystem": true]), ChromeAppearance(mode: "paper", followsSystem: true))
    }
}
