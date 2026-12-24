import Foundation
import PillCore
import XCTest

final class ShareInboxTests: XCTestCase {
    private func paired(by key: String = ShareInbox.hubTokenKey) throws -> MemoryStore {
        let store = MemoryStore()
        try store.set("x", for: key)
        return store
    }

    func testUnpairedUntilTheTokenOrThePushHubIsThere() throws {
        XCTAssertFalse(try ShareInbox.isPaired(store: MemoryStore()))
        XCTAssertTrue(try ShareInbox.isPaired(store: try paired()))
        XCTAssertTrue(try ShareInbox.isPaired(store: try paired(by: PillKeys.pushHubId)))
        // Another key, or an empty value, is not a pairing.
        XCTAssertFalse(try ShareInbox.isPaired(store: try paired(by: "theme.mode")))
        let empty = MemoryStore()
        try empty.set(Data(), for: ShareInbox.hubTokenKey)
        XCTAssertFalse(try ShareInbox.isPaired(store: empty))
    }

    func testAKeychainThatCannotBeReadIsAFailureNotUnpaired() throws {
        // errSecMissingEntitlement (a profile without the App Group) on every read.
        final class Unreadable: SecureStore {
            func data(for key: String) throws -> Data? { throw SecureStoreError.status(-34018) }
            func set(_ data: Data, for key: String) throws {}
            func delete(_ key: String) throws {}
        }
        XCTAssertThrowsError(try ShareInbox.isPaired(store: Unreadable()))
        XCTAssertEqual(ShareInbox.save(PendingShare(text: "hi"), store: Unreadable()), .failed)
        // Nothing there and nothing failed: not paired.
        XCTAssertEqual(ShareInbox.save(PendingShare(text: "hi"), store: MemoryStore()), .notPaired)
        // One key unreadable, the other there: paired.
        final class HalfReadable: SecureStore {
            func data(for key: String) throws -> Data? {
                if key == ShareInbox.hubTokenKey { throw SecureStoreError.status(-34018) }
                return key == PillKeys.pushHubId ? Data("hub".utf8) : nil
            }
            func set(_ data: Data, for key: String) throws {}
            func delete(_ key: String) throws {}
        }
        XCTAssertTrue(try ShareInbox.isPaired(store: HalfReadable()))
        XCTAssertEqual(ShareInbox.save(PendingShare(text: "hi"), store: HalfReadable()), .saved)
    }

    func testAPageWithoutAWebAddressFallsThroughToTheAttachment() {
        XCTAssertTrue(ShareInbox.pageHasWebAddress(["url": "https://example.com"]))
        for page: [String: Any]? in [nil, [:], ["url": "about:blank"], ["url": "file:///x"], ["url": 7], ["title": "T"]] {
            XCTAssertFalse(ShareInbox.pageHasWebAddress(page), String(describing: page))
        }
        // The link read from the same attachment is kept, and the page's title still comes first.
        let share = ShareInbox.share(itemTitle: nil, url: "https://link.example/a", text: nil, contentText: nil, page: ["url": "about:blank", "title": "Page"])
        XCTAssertEqual(share, PendingShare(title: "Page", url: "https://link.example/a"))
    }

    func testTheSavedNotificationIsScopedByTheAppGroup() {
        XCTAssertEqual(ShareInbox.savedNotificationName(appGroup: "group.dev.pill.app"), "group.dev.pill.app.share.saved")
    }

    func testTheTokenKeyIsTheWebClientsAndAWebKey() {
        XCTAssertEqual(ShareInbox.hubTokenKey, "hub.token")
        XCTAssertTrue(PillKeys.isWebKey(ShareInbox.hubTokenKey))
    }

    func testSavedOnlyWhenPairedAndNotEmpty() throws {
        let store = try paired()
        let share = PendingShare(title: "A page", url: "https://example.com/a")
        XCTAssertEqual(ShareInbox.save(share, store: store), .saved)
        XCTAssertTrue(PendingShare.isWaiting(in: store))
        XCTAssertEqual(try PendingShare.take(from: store), share)
        XCTAssertFalse(PendingShare.isWaiting(in: store))
    }

    func testNotPairedKeepsNothing() {
        let store = MemoryStore()
        XCTAssertEqual(ShareInbox.save(PendingShare(text: "hello"), store: store), .notPaired)
        XCTAssertFalse(PendingShare.isWaiting(in: store))
    }

    func testEmptyIsNothingToSaveEvenUnpaired() throws {
        XCTAssertEqual(ShareInbox.save(PendingShare(), store: try paired()), .empty)
        XCTAssertEqual(ShareInbox.save(PendingShare(title: "", text: "", url: ""), store: MemoryStore()), .empty)
    }

    func testAFailedWriteSaysSo() throws {
        final class ReadOnly: SecureStore {
            func data(for key: String) throws -> Data? { key == ShareInbox.hubTokenKey ? Data("x".utf8) : nil }
            func set(_ data: Data, for key: String) throws { throw SecureStoreError.status(-1) }
            func delete(_ key: String) throws {}
        }
        XCTAssertEqual(ShareInbox.save(PendingShare(text: "hi"), store: ReadOnly()), .failed)
    }

    func testOutcomeMessages() {
        XCTAssertEqual(ShareInbox.Outcome.saved.message, "Draft saved")
        XCTAssertEqual(ShareInbox.Outcome.notPaired.message, "Pair Pill first")
        XCTAssertEqual(ShareInbox.Outcome.empty.message, "Nothing to share")
        XCTAssertEqual(ShareInbox.Outcome.failed.message, "Couldn't save")
    }

    func testASafariPageComesFirst() {
        let page: [String: Any] = ["url": "https://example.com/post", "title": "A post", "selection": "the quote"]
        let share = ShareInbox.share(itemTitle: "Item", url: "https://other.example", text: "plain", contentText: "body", page: page)
        XCTAssertEqual(share, PendingShare(title: "A post", text: "the quote", url: "https://example.com/post"))
    }

    func testAttachmentsFillWhatThePageLeavesOut() {
        let page: [String: Any] = ["url": "https://example.com/post", "title": "  ", "selection": ""]
        let share = ShareInbox.share(itemTitle: "Item", url: "https://other.example", text: nil, contentText: "body", page: page)
        XCTAssertEqual(share, PendingShare(title: "Item", text: "body", url: "https://example.com/post"))
    }

    func testAPageAddressMustBeAWebAddress() {
        for bad in ["javascript:alert(1)", "file:///etc/hosts", "about:blank", "", "not a url"] {
            let share = ShareInbox.share(itemTitle: nil, url: "https://fallback.example", text: nil, contentText: nil, page: ["url": bad])
            XCTAssertEqual(share.url, "https://fallback.example", bad)
        }
        let http = ShareInbox.share(itemTitle: nil, url: nil, text: nil, contentText: nil, page: ["url": " HTTP://Example.com/x "])
        XCTAssertEqual(http.url, "HTTP://Example.com/x")
    }

    func testNoPageIsTheAttachmentsAlone() {
        XCTAssertEqual(
            ShareInbox.share(itemTitle: "T", url: "https://a.example", text: "t", contentText: "c", page: nil),
            PendingShare(title: "T", text: "t", url: "https://a.example")
        )
        XCTAssertTrue(ShareInbox.share(itemTitle: " ", url: nil, text: "\n", contentText: nil, page: [:]).isEmpty)
    }

    func testAPageValueOfTheWrongTypeIsIgnored() {
        let page: [String: Any] = ["url": 42, "title": ["x"], "selection": NSNull()]
        XCTAssertEqual(ShareInbox.share(itemTitle: nil, url: nil, text: "t", contentText: nil, page: page), PendingShare(text: "t"))
    }
}
