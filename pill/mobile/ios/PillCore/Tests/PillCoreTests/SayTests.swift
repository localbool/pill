import Foundation
import XCTest
@testable import PillCore

/// Words with something put in them, as Android's `Say.kt` does it (`WordsTest.kt`). With no table in the test's own bundle, a
/// word looked up is its English.
final class SayTests: XCTestCase {
    func testAValueInChineseGetsASpaceBesideLatinAndDigitsAlone() {
        XCTAssertEqual(Say.fill("搜索%@个项目", "12"), "搜索 12 个项目")
        XCTAssertEqual(Say.fill("%@个等待中", "999+"), "999+ 个等待中")
        XCTAssertEqual(Say.fill("到%@", "Pill"), "到 Pill")
        XCTAssertEqual(Say.fill("到%@", "发布检查"), "到发布检查")
        XCTAssertEqual(Say.fill("到“%@”", "Pill"), "到“Pill”")
        XCTAssertEqual(Say.fill("到%@", "\u{2068}Pill\u{2069}"), "到 \u{2068}Pill\u{2069}", "a name's bidi marks are looked through")
    }

    func testEnglishIsLeftAsItIsWritten() {
        XCTAssertEqual(Say.fill("Search %@ projects", "12"), "Search 12 projects")
        XCTAssertEqual(Say.fill("%@m", "12"), "12m")
        XCTAssertEqual(Say.fill(" in %@", "100%@"), " in 100%@", "a name that looks like a placeholder stays one name")
        XCTAssertEqual(Say.fill("%2$@, %1$@", "a", "b"), "b, a")
        XCTAssertEqual(Say.fill("Close"), "Close")
    }

    func testTheAssistantsDefaultNameIsAWordAndAnyOtherIsItsName() {
        XCTAssertEqual(Say.assistant(ShareTargets.defaultAssistantName), "Assistant")
        XCTAssertEqual(Say.assistant("Robin"), "Robin")
    }

    func testWithNoTableAWordIsItsEnglish() {
        XCTAssertEqual(Say.separator, ", ")
        XCTAssertEqual(ShareInbox.saveTitle("Pill"), "Save draft in Pill")
        XCTAssertEqual(ShareInbox.Outcome.saved.message(to: "Pill"), "Draft saved in Pill")
        XCTAssertEqual(PushPresentation.fallbackTitle, "New Pill notification")
        XCTAssertEqual(WidgetWords.meta("pill", " ", "Writer"), "pill, Writer")
    }
}
