// A reply typed on the lock screen to the assistant's In-app message: the payload's reply field, the handle the
// notification service extension records, the queue the page reads, and the relay that tells the notification how it
// ended, each bound to the paired hub. The E2EE vector (`in_app_assistant_quick_reply`) is opened and shown as a device with private previews shows it.

import Foundation
import XCTest
@testable import PillCore

final class QuickReplyPayloadTests: XCTestCase {
    func testTheSealedInAppVectorOpensToAPrivateReplyableNotification() throws {
        let v = try XCTUnwrap(try loadVectors().vectors.first { $0.name == "in_app_assistant_quick_reply" })
        let json = try PushCrypto.open(deviceSk: try b64(v.device_sk), hubId: v.hub_id, deviceId: v.device_id, ct: v.ct)
        XCTAssertEqual(json, v.plaintext)
        let p = try XCTUnwrap(PushPayloadV1.parse(json))
        XCTAssertEqual(p.kind, .inAppAssistant)
        XCTAssertFalse(p.kind.isAsk)
        XCTAssertEqual(p.sound, .subtle)
        XCTAssertEqual(p.quickReply, QuickReplyAction(channel: "In-app", replyLabel: "Reply", placeholder: "Message Robin"))
        XCTAssertNil(p.quickApprove)
        let shown = PushPresentation.make(p)
        // Private previews: the hub's "New message", never the words; the assistant's name as the title.
        XCTAssertEqual(shown.title, "Robin")
        XCTAssertEqual(shown.body, "New message")
        XCTAssertEqual(shown.categoryIdentifier, PushPresentation.inAppCategory)
        XCTAssertEqual(shown.categoryIdentifier, "PILL_IN_APP_ASSISTANT")
        XCTAssertEqual(PushPresentation.replyAction, "PILL_IN_APP_REPLY")
        XCTAssertEqual(shown.badge, 2)
        XCTAssertEqual(shown.userInfo["collapse_id"], "in_app:thr_01M9V5TESTASSISTANT0000000")
        XCTAssertEqual(shown.userInfo["deep_link"], "pill://thread/thr_01M9V5TESTASSISTANT0000000")
        // The channel is never in userInfo: only a handle, once the extension records it.
        XCTAssertNil(shown.userInfo["pill_qr_handle"])
        XCTAssertFalse(shown.userInfo.values.contains("In-app"))
    }

    /// `pill.push.v1`'s sounds on iOS: `subtle` plays the standard sound (iOS has no softer one), `none` none.
    func testSoundMapping() throws {
        let sound = { (name: String) -> (PushPayloadV1.Sound, Bool) in
            let p = PushPayloadV1.parse("{\"v\":1,\"id\":\"n\",\"kind\":\"in_app_assistant\",\"sound\":\"\(name)\"}")!
            return (p.sound, PushPresentation.make(p).playsSound)
        }
        XCTAssertEqual(sound("default").0, .standard)
        XCTAssertTrue(sound("default").1)
        XCTAssertEqual(sound("subtle").0, .subtle)
        XCTAssertTrue(sound("subtle").1)
        XCTAssertEqual(sound("none").0, .silent)
        XCTAssertFalse(sound("none").1)
        XCTAssertEqual(sound("SUBTLE").0, .standard)
    }

    func testReplyChannelRule() {
        XCTAssertTrue(PushPayloadV1.isReplyChannel("In-app"))
        XCTAssertTrue(PushPayloadV1.isReplyChannel(String(repeating: "c", count: 64)))
        XCTAssertTrue(PushPayloadV1.isReplyChannel(" a "))
        XCTAssertFalse(PushPayloadV1.isReplyChannel(String(repeating: "c", count: 65)))
        XCTAssertFalse(PushPayloadV1.isReplyChannel(String(repeating: "🚀", count: 33)))
        XCTAssertTrue(PushPayloadV1.isReplyChannel(String(repeating: "🚀", count: 32)))
        for bad in ["", " ", "   ", "In-app\n", "a\u{7f}", "a\u{85}b", "\t"] {
            XCTAssertFalse(PushPayloadV1.isReplyChannel(bad), bad.debugDescription)
        }
    }

    func testAReplyOnlyOnTheAssistantsMessage() {
        let ask = PushPayloadV1.parse("{\"v\":1,\"id\":\"n\",\"kind\":\"inbox_ask_blocking\",\"quick_reply\":{\"channel\":\"In-app\"}}")
        XCTAssertNil(ask?.quickReply)
        XCTAssertNil(PushPresentation.make(ask!).categoryIdentifier)
        let plain = PushPayloadV1.parse("{\"v\":1,\"id\":\"n\",\"kind\":\"in_app_assistant\"}")
        XCTAssertNil(plain?.quickReply)
        XCTAssertNil(PushPresentation.make(plain!).categoryIdentifier)
    }
}

final class QuickReplyQueueTests: XCTestCase {
    private let reply = QuickReplyAction(channel: "In-app", replyLabel: "Reply", placeholder: "Message")
    private let hub = "hub_01TESTPAIRED"

    func testRecordingPutsOnlyTheHandleInUserInfo() throws {
        let store = MemoryStore()
        let pending = QuickReplyPending(store: store)
        let p = try XCTUnwrap(PushPayloadV1.parse("{\"v\":1,\"id\":\"n\",\"kind\":\"in_app_assistant\",\"deep_link\":\"pill://thread/thr_a\",\"quick_reply\":{\"channel\":\"In-app\"}}"))
        let shown = PushPresentation.make(p).recordingQuickReply(in: pending, pairedHub: hub)
        let handle = try XCTUnwrap(shown.userInfo["pill_qr_handle"])
        XCTAssertTrue(QuickApprovePending.isHandle(handle))
        XCTAssertNil(shown.quickReply)
        XCTAssertEqual(shown.categoryIdentifier, "PILL_IN_APP_ASSISTANT")
        XCTAssertEqual(Set(shown.userInfo.keys), ["id", "kind", "deep_link", "pill_qr_handle", "pill_hub_id"])
        XCTAssertEqual(shown.userInfo["pill_hub_id"], hub)
        XCTAssertEqual(pending.all().map(\.hubId), [hub])
        XCTAssertEqual(pending.take(handle: handle)?.channel, "In-app")
        XCTAssertNil(pending.take(handle: handle), "a handle is used once")
    }

    func testAFailedRecordingDropsTheReplyField() throws {
        let p = try XCTUnwrap(PushPayloadV1.parse("{\"v\":1,\"id\":\"n\",\"kind\":\"in_app_assistant\",\"quick_reply\":{\"channel\":\"In-app\"}}"))
        let shown = PushPresentation.make(p).recordingQuickReply(in: QuickReplyPending(store: FailingStore()), pairedHub: hub)
        XCTAssertNil(shown.categoryIdentifier)
        XCTAssertNil(shown.userInfo["pill_qr_handle"])
        XCTAssertNil(shown.userInfo["pill_hub_id"])
    }

    func testForgedUserInfoQueuesNothing() throws {
        let store = MemoryStore()
        let pending = QuickReplyPending(store: store)
        let queue = QuickReplyQueue(store: store)
        try pending.put(reply, hubId: hub)
        for info: [AnyHashable: Any] in [
            [:],
            ["deep_link": "pill://thread/thr_a"],
            ["pill_qr_handle": String(repeating: "a", count: 32), "deep_link": "pill://thread/thr_a"],
            ["pill_qr_handle": "not-a-handle", "channel": "In-app"],
        ] {
            // No handle known: the chat may be on a hub paired before, so Pill opens without it.
            XCTAssertEqual(QuickReplyAnswer.reply(userInfo: info, text: "hi", pairedHub: hub, pending: pending, queue: queue), .open(nil))
        }
        XCTAssertTrue(queue.all().isEmpty)
        // A pairing link in a forged notification is never opened, even one naming the paired hub.
        XCTAssertEqual(QuickReplyAnswer.reply(userInfo: ["deep_link": "pill://pair?x"], text: "hi", pairedHub: hub, pending: pending, queue: queue), .open(nil))
        XCTAssertEqual(QuickReplyAnswer.reply(userInfo: ["deep_link": "pill://pair?x", "pill_hub_id": hub], text: "hi", pairedHub: hub, pending: pending, queue: queue), .open(nil))
        XCTAssertTrue(queue.all().isEmpty)
    }

    /// The link check itself, not a missing handle: a valid handle of the paired hub, refused for its words, never opens
    /// a pairing link.
    func testARefusedReplyOnThePairedHubNeverOpensAPairingLink() throws {
        let store = MemoryStore()
        let pending = QuickReplyPending(store: store)
        let queue = QuickReplyQueue(store: store)
        let handle = try pending.put(reply, hubId: hub)
        let info: [AnyHashable: Any] = ["pill_qr_handle": handle, "pill_hub_id": hub, "deep_link": "pill://pair?x"]
        XCTAssertEqual(QuickReplyAnswer.reply(userInfo: info, text: "  ", pairedHub: hub, pending: pending, queue: queue), .open(nil))
        XCTAssertNil(pending.take(handle: handle), "spent all the same")
        XCTAssertTrue(queue.all().isEmpty)
    }

    /// A full queue on the paired hub is that hub's own refusal: the chat it names opens, nothing is dropped.
    func testAFullQueueOnThePairedHubKeepsTheLink() throws {
        let store = MemoryStore()
        let pending = QuickReplyPending(store: store)
        let queue = QuickReplyQueue(store: store)
        for i in 0..<QuickReplyQueue.maxEntries { try queue.append(channel: "In-app", text: "m\(i)", hubId: hub) }
        let handle = try pending.put(reply, hubId: hub)
        let info: [AnyHashable: Any] = ["pill_qr_handle": handle, "pill_hub_id": hub, "deep_link": "pill://thread/thr_a"]
        XCTAssertEqual(QuickReplyAnswer.reply(userInfo: info, text: "one more", pairedHub: hub, pending: pending, queue: queue), .open("pill://thread/thr_a"))
        XCTAssertEqual(queue.all().count, QuickReplyQueue.maxEntries)
        XCTAssertFalse(queue.all().contains { $0.text == "one more" })
    }

    func testAValidHandleQueuesTheReplyOnceUnderItsOwnId() throws {
        let store = MemoryStore()
        let pending = QuickReplyPending(store: store, now: { Date(timeIntervalSince1970: 1_800_000_000) })
        let queue = QuickReplyQueue(store: store, now: { Date(timeIntervalSince1970: 1_800_000_001) })
        let handle = try pending.put(reply, hubId: hub)
        let info: [AnyHashable: Any] = ["pill_qr_handle": handle, "deep_link": "pill://thread/thr_a"]
        guard case .queued(let entry) = QuickReplyAnswer.reply(userInfo: info, text: "On my way\n", pairedHub: hub, pending: pending, queue: queue) else {
            return XCTFail("not queued")
        }
        XCTAssertEqual(entry.channel, "In-app")
        XCTAssertEqual(entry.hubId, hub)
        XCTAssertEqual(entry.text, "On my way\n", "the words as typed")
        XCTAssertEqual(entry.at, 1_800_000_001_000)
        XCTAssertTrue(QuickReplyQueue.isClientMsgId(entry.clientMsgId))
        XCTAssertTrue(entry.clientMsgId.hasPrefix("qr"))
        XCTAssertEqual(entry.clientMsgId.count, 34)
        XCTAssertEqual(queue.all(), [entry])
        // The same notification again: the handle is spent, read as one unknown.
        XCTAssertEqual(QuickReplyAnswer.reply(userInfo: info, text: "again", pairedHub: hub, pending: pending, queue: queue), .open(nil))
        // As the plugin hands it to the web (`checkReplies` in quickReply.ts).
        let d = entry.dictionary
        XCTAssertEqual(d["clientMsgId"] as? String, entry.clientMsgId)
        XCTAssertEqual(d["channel"] as? String, "In-app")
        XCTAssertEqual(d["text"] as? String, "On my way\n")
        XCTAssertEqual(d["at"] as? Int64, 1_800_000_001_000)
        XCTAssertEqual(d["hubId"] as? String, hub)
    }

    func testWordsNotWorthSendingOrTooLongQueueNothing() throws {
        let store = MemoryStore()
        let pending = QuickReplyPending(store: store)
        let queue = QuickReplyQueue(store: store)
        for text in ["", "  \n\t", String(repeating: "x", count: 4001)] {
            let handle = try pending.put(reply, hubId: hub)
            XCTAssertEqual(QuickReplyAnswer.reply(userInfo: ["pill_qr_handle": handle], text: text, pairedHub: hub, pending: pending, queue: queue), .open(nil))
            // The paired hub's own chat: refused for the words, the link stays.
            let again = try pending.put(reply, hubId: hub)
            let info: [AnyHashable: Any] = ["pill_qr_handle": again, "deep_link": "pill://thread/thr_a"]
            XCTAssertEqual(QuickReplyAnswer.reply(userInfo: info, text: text, pairedHub: hub, pending: pending, queue: queue), .open("pill://thread/thr_a"))
        }
        let handle = try pending.put(reply, hubId: hub)
        guard case .queued = QuickReplyAnswer.reply(userInfo: ["pill_qr_handle": handle], text: String(repeating: "x", count: 4000), pairedHub: hub, pending: pending, queue: queue) else {
            return XCTFail("4000 units is kept")
        }
        XCTAssertEqual(queue.all().count, 1)
    }

    func testReadNotTakenUntilDoneAndNeverPastFifty() throws {
        let queue = QuickReplyQueue(store: MemoryStore())
        var ids: [String] = []
        for i in 0..<50 { ids.append(try queue.append(channel: "In-app", text: "m\(i)", hubId: hub).clientMsgId) }
        // Full: a new reply is refused rather than one waiting dropped.
        XCTAssertThrowsError(try queue.append(channel: "In-app", text: "one more", hubId: hub))
        XCTAssertEqual(queue.all().map(\.clientMsgId), ids)
        XCTAssertEqual(queue.all().count, 50, "reading takes nothing")
        try queue.remove(Array(ids.prefix(2)) + ["qrunknown000000000000000000000000"])
        XCTAssertEqual(queue.all().map(\.clientMsgId), Array(ids.dropFirst(2)))
        XCTAssertNoThrow(try queue.append(channel: "In-app", text: "fits again", hubId: hub))
        XCTAssertThrowsError(try queue.append(channel: "In-app\n", text: "x", hubId: hub))
    }

    func testAWeekOldReplyGoes() throws {
        let store = MemoryStore()
        var now = Date(timeIntervalSince1970: 1_800_000_000)
        let queue = QuickReplyQueue(store: store, now: { now })
        try queue.append(channel: "In-app", text: "old", hubId: hub)
        now = now.addingTimeInterval(QuickReplyQueue.maxAge + 1)
        XCTAssertTrue(queue.all().isEmpty)
    }

    func testClientMsgIdRule() {
        XCTAssertTrue(QuickReplyQueue.isClientMsgId("qr" + String(repeating: "a", count: 32)))
        XCTAssertTrue(QuickReplyQueue.isClientMsgId("abcdefgh"))
        XCTAssertFalse(QuickReplyQueue.isClientMsgId("abcdefg"))
        XCTAssertFalse(QuickReplyQueue.isClientMsgId(String(repeating: "a", count: 65)))
        XCTAssertFalse(QuickReplyQueue.isClientMsgId("qr aaaaaaaa"))
        XCTAssertFalse(QuickReplyQueue.isClientMsgId("qr.aaaaaaaa"))
    }
}

final class QuickReplyHubTests: XCTestCase {
    private let reply = QuickReplyAction(channel: "In-app", replyLabel: "Reply", placeholder: "Message")
    private let hubA = "hub_01TESTPAIRED"
    private let hubB = "hub_01TESTOTHER"
    private let inApp = #"{"v":1,"id":"n","kind":"in_app_assistant","deep_link":"pill://thread/thr_a","quick_reply":{"channel":"In-app"}}"#

    func testWithNoPairedHubNoHandleIsRecorded() throws {
        let p = try XCTUnwrap(PushPayloadV1.parse(inApp))
        let pending = QuickReplyPending(store: MemoryStore())
        for paired: String? in [nil, ""] {
            let shown = PushPresentation.make(p).recordingQuickReply(in: pending, pairedHub: paired)
            XCTAssertNil(shown.categoryIdentifier, "no reply field")
            XCTAssertNil(shown.userInfo["pill_qr_handle"])
            XCTAssertNil(shown.quickReply)
        }
        XCTAssertThrowsError(try pending.put(reply, hubId: ""))
        XCTAssertThrowsError(try pending.put(reply, hubId: "hub with spaces"))
        XCTAssertTrue(pending.all().isEmpty)
    }

    func testAReplyOnAnotherHubsNotificationIsDropped() throws {
        let store = MemoryStore()
        let pending = QuickReplyPending(store: store)
        let queue = QuickReplyQueue(store: store)
        for paired: String? in [hubB, nil, ""] {
            let handle = try pending.put(reply, hubId: hubA)
            let info: [AnyHashable: Any] = ["pill_qr_handle": handle, "deep_link": "pill://thread/thr_a"]
            // Pill opens without the older hub's chat (as the desktop's and Android's follow-ups do).
            XCTAssertEqual(QuickReplyAnswer.reply(userInfo: info, text: "hi", pairedHub: paired, pending: pending, queue: queue), .open(nil))
            // Spent all the same: the hub paired later never gets it either.
            XCTAssertNil(pending.take(handle: handle))
        }
        XCTAssertTrue(queue.all().isEmpty)
        XCTAssertThrowsError(try queue.append(channel: "In-app", text: "hi", hubId: ""))
    }

    func testReadingGivesOnlyThePairedHubsRepliesAndLetsGoOfTheRest() throws {
        let store = MemoryStore()
        let queue = QuickReplyQueue(store: store)
        let a1 = try queue.append(channel: "In-app", text: "one", hubId: hubA)
        try queue.append(channel: "In-app", text: "two", hubId: hubB)
        let a3 = try queue.append(channel: "In-app", text: "three", hubId: hubA)
        XCTAssertEqual(try queue.all(for: hubA), [a1, a3])
        XCTAssertEqual(queue.all(), [a1, a3], "the other hub's reply is gone from the device")
        XCTAssertEqual(try queue.all(for: hubA).map { $0.dictionary["hubId"] as? String }, [hubA, hubA])
        // With no hub paired nothing is handed over, and nothing is let go of: unpairing wipes them. (A paired hub that
        // cannot be read is refused before this, by `quickRepliesRead`.)
        XCTAssertTrue(try queue.all(for: nil).isEmpty)
        XCTAssertTrue(try queue.all(for: "").isEmpty)
        XCTAssertEqual(queue.all(), [a1, a3])
        XCTAssertNotNil(try store.data(for: PillKeys.quickReplies))
        XCTAssertEqual(try queue.all(for: hubA), [a1, a3])
    }

    /// A Keychain that cannot be read is not a queue with none waiting: the read throws (`quickRepliesRead` refuses, the
    /// page reads null and keeps its wait), and nothing is let go of. Unpaired is still none, without a read.
    func testAKeychainThatCannotBeReadIsNotAnEmptyQueue() throws {
        let store = UnreadableStore()
        let queue = QuickReplyQueue(store: store)
        try queue.append(channel: "In-app", text: "kept", hubId: hubA)
        store.unreadable = true
        XCTAssertThrowsError(try queue.all(for: hubA))
        XCTAssertTrue(try queue.all(for: nil).isEmpty)
        XCTAssertTrue(try queue.all(for: "").isEmpty)
        XCTAssertEqual(store.writes, 1, "nothing written, nothing let go of")
        store.unreadable = false
        XCTAssertEqual(try queue.all(for: hubA).map(\.text), ["kept"])
        // Words stored that do not decode read as none, never as a failure the page would wait on for good.
        try store.set(Data("not json".utf8), for: PillKeys.quickReplies)
        XCTAssertEqual(try queue.all(for: hubA), [])
    }

    func testPairingWithAnotherHubOrUnpairingForgetsEveryReply() throws {
        let store = MemoryStore()
        let pending = QuickReplyPending(store: store)
        let queue = QuickReplyQueue(store: store)
        let fill: () throws -> Void = {
            try pending.put(self.reply, hubId: self.hubA)
            try queue.append(channel: "In-app", text: "hi", hubId: self.hubA)
        }
        // Nothing paired before: nothing of a pairing to keep.
        try fill()
        XCTAssertTrue(try QuickReplyBinding.bind(hubId: hubA, in: store))
        XCTAssertTrue(pending.all().isEmpty)
        XCTAssertTrue(queue.all().isEmpty)
        // The same hub again (a token refresh) keeps them.
        try store.set(hubA, for: PillKeys.pushHubId)
        try fill()
        XCTAssertFalse(try QuickReplyBinding.bind(hubId: hubA, in: store))
        XCTAssertEqual(pending.all().count, 1)
        XCTAssertEqual(queue.all().count, 1)
        // Another hub: both gone.
        XCTAssertTrue(try QuickReplyBinding.bind(hubId: hubB, in: store))
        XCTAssertNil(try store.data(for: PillKeys.quickReplyPending))
        XCTAssertNil(try store.data(for: PillKeys.quickReplies))
        // Unpairing: both gone.
        try fill()
        try QuickReplyBinding.forget(in: store)
        XCTAssertTrue(pending.all().isEmpty)
        XCTAssertTrue(queue.all().isEmpty)
        XCTAssertThrowsError(try QuickReplyBinding.forget(in: FailingStore()))
    }

    func testOneStoredWithoutAHubIsDroppedNeverSent() throws {
        let store = MemoryStore()
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let pending = QuickReplyPending(store: store, now: { now })
        let queue = QuickReplyQueue(store: store, now: { now })
        let legacyHandle = String(repeating: "a", count: 32)
        try store.set(#"[{"handle":"\#(legacyHandle)","channel":"In-app","createdAt":1800000000000}]"#, for: PillKeys.quickReplyPending)
        XCTAssertTrue(pending.all().isEmpty)
        let info: [AnyHashable: Any] = ["pill_qr_handle": legacyHandle]
        XCTAssertEqual(QuickReplyAnswer.reply(userInfo: info, text: "hi", pairedHub: hubA, pending: pending, queue: queue), .open(nil))
        XCTAssertNil(try store.data(for: PillKeys.quickReplyPending), "let go of")
        let legacy = #"{"clientMsgId":"qr\#(String(repeating: "b", count: 32))","channel":"In-app","text":"old","at":1800000000000}"#
        let bound = #"{"clientMsgId":"qr\#(String(repeating: "c", count: 32))","channel":"In-app","text":"new","at":1800000000000,"hubId":"\#(hubA)"}"#
        try store.set("[\(legacy),\(bound)]", for: PillKeys.quickReplies)
        XCTAssertEqual(queue.all().map(\.text), ["new"])
        XCTAssertEqual(try queue.all(for: hubA).map(\.text), ["new"])
        let kept = try JSONDecoder().decode([QuickReplyEntry].self, from: try XCTUnwrap(store.data(for: PillKeys.quickReplies)))
        XCTAssertEqual(kept.map(\.hubId), [hubA], "the reply without a hub is gone from the device")
    }

    /// A handle gone from the paired hub's own notification (a week old, or past the newest 50) queues nothing, but the
    /// chat it names is on the hub paired now: it opens, as Android's and the desktop's follow-ups do.
    func testAGoneHandleOnThePairedHubsNotificationKeepsTheLink() throws {
        let store = MemoryStore()
        var now = Date(timeIntervalSince1970: 1_800_000_000)
        let pending = QuickReplyPending(store: store, now: { now })
        let queue = QuickReplyQueue(store: store, now: { now })
        let p = try XCTUnwrap(PushPayloadV1.parse(inApp))
        let link = "pill://thread/thr_a"

        // A week old.
        let aged = PushPresentation.make(p).recordingQuickReply(in: pending, pairedHub: hubA).userInfo
        XCTAssertEqual(aged["pill_hub_id"], hubA)
        now = now.addingTimeInterval(QuickReplyPending.maxAge + 1)
        XCTAssertEqual(QuickReplyAnswer.reply(userInfo: aged, text: "hi", pairedHub: hubA, pending: pending, queue: queue), .open(link))

        // Past the newest 50.
        let evicted = PushPresentation.make(p).recordingQuickReply(in: pending, pairedHub: hubA).userInfo
        for _ in 0..<QuickReplyPending.maxEntries { try pending.put(reply, hubId: hubA) }
        XCTAssertEqual(pending.all().count, QuickReplyPending.maxEntries)
        XCTAssertNil(pending.take(handle: try XCTUnwrap(evicted["pill_qr_handle"])), "evicted")
        XCTAssertEqual(QuickReplyAnswer.reply(userInfo: evicted, text: "hi", pairedHub: hubA, pending: pending, queue: queue), .open(link))

        // The same notifications once another hub is paired (pairing anew lets go of every handle): no chat.
        for info in [aged, evicted] {
            for paired: String? in [hubB, nil, ""] {
                XCTAssertEqual(QuickReplyAnswer.reply(userInfo: info, text: "hi", pairedHub: paired, pending: pending, queue: queue), .open(nil))
            }
        }
        // Naming no hub, or a malformed one: no chat.
        XCTAssertEqual(QuickReplyAnswer.reply(userInfo: ["deep_link": link, "pill_hub_id": ""], text: "hi", pairedHub: hubA, pending: pending, queue: queue), .open(nil))
        XCTAssertEqual(QuickReplyAnswer.reply(userInfo: ["deep_link": link, "pill_hub_id": 7], text: "hi", pairedHub: hubA, pending: pending, queue: queue), .open(nil))
        XCTAssertTrue(queue.all().isEmpty, "nothing queued without a handle")
    }

    /// A Keychain that cannot be read is not an empty store: recording a handle or queuing a reply throws rather than
    /// writing over what is stored with the new one alone.
    func testAKeychainThatCannotBeReadIsNeverWrittenOver() throws {
        let store = UnreadableStore()
        let pending = QuickReplyPending(store: store)
        let queue = QuickReplyQueue(store: store)
        let handle = try pending.put(reply, hubId: hubA)
        try queue.append(channel: "In-app", text: "kept", hubId: hubA)
        XCTAssertEqual(store.writes, 2)
        store.unreadable = true
        XCTAssertThrowsError(try pending.put(reply, hubId: hubA))
        XCTAssertThrowsError(try queue.append(channel: "In-app", text: "new", hubId: hubA))
        XCTAssertEqual(store.writes, 2, "nothing written")
        // The extension offers no reply field it could not record.
        let p = try XCTUnwrap(PushPayloadV1.parse(inApp))
        let shown = PushPresentation.make(p).recordingQuickReply(in: pending, pairedHub: hubA)
        XCTAssertNil(shown.categoryIdentifier)
        XCTAssertNil(shown.userInfo["pill_qr_handle"])
        XCTAssertNil(shown.userInfo["pill_hub_id"])
        XCTAssertEqual(store.writes, 2)
        store.unreadable = false
        XCTAssertEqual(pending.all().map(\.handle), [handle])
        XCTAssertEqual(queue.all().map(\.text), ["kept"])
    }

    func testTheFollowUpKeepsTheCollapseIdAndTheLink() {
        let original: [AnyHashable: Any] = [
            "id": "n", "kind": "in_app_assistant", "collapse_id": "in_app:thr_a",
            "deep_link": "pill://thread/thr_a", "pill_qr_handle": String(repeating: "a", count: 32),
        ]
        XCTAssertEqual(
            QuickReplyAnswer.followUpUserInfo(replacing: original, link: "pill://thread/thr_a"),
            ["deep_link": "pill://thread/thr_a", "collapse_id": "in_app:thr_a"]
        )
        XCTAssertEqual(QuickReplyAnswer.followUpUserInfo(replacing: original, link: nil), ["collapse_id": "in_app:thr_a"])
        XCTAssertEqual(QuickReplyAnswer.followUpUserInfo(replacing: ["collapse_id": ""], link: nil), [:])
        XCTAssertEqual(QuickReplyAnswer.followUpUserInfo(replacing: ["collapse_id": 7], link: "pill://thread/thr_a"), ["deep_link": "pill://thread/thr_a"])
    }
}

final class QuickReplyRelayTests: XCTestCase {
    private let queue = DispatchQueue(label: "relay-test")

    func testSettledSentOrRefusedOnceAndNotAgain() {
        let relay = QuickReplyRelay()
        let sent = expectation(description: "sent")
        let refused = expectation(description: "refused")
        relay.wait(for: "qraaaaaaaa", timeout: 5, on: queue) { XCTAssertEqual($0, .sent); sent.fulfill() }
        relay.wait(for: "qrbbbbbbbb", timeout: 5, on: queue) { XCTAssertEqual($0, .refused); refused.fulfill() }
        XCTAssertTrue(relay.isWaiting("qraaaaaaaa"))
        relay.settle(sent: ["qraaaaaaaa", "qrnotwaited"], refused: ["qrbbbbbbbb"])
        relay.settle(sent: ["qraaaaaaaa"], refused: [])
        wait(for: [sent, refused], timeout: 2)
        XCTAssertFalse(relay.isWaiting("qraaaaaaaa"))
    }

    func testNoAnswerInTimeReadsAsWaitingAndALateOneChangesNothing() {
        let relay = QuickReplyRelay()
        let waited = expectation(description: "waiting")
        waited.assertForOverFulfill = true
        relay.wait(for: "qrcccccccc", timeout: 0.05, on: queue) { XCTAssertEqual($0, .waiting); waited.fulfill() }
        wait(for: [waited], timeout: 2)
        relay.settle(sent: ["qrcccccccc"], refused: [])
        XCTAssertFalse(relay.isWaiting("qrcccccccc"))
    }
}

/// A store whose reads fail while `unreadable` (a locked or broken Keychain), counting writes.
private final class UnreadableStore: SecureStore {
    var unreadable = false
    var writes = 0
    private let inner = MemoryStore()
    func data(for key: String) throws -> Data? {
        if unreadable { throw SecureStoreError.status(-25308) }
        return try inner.data(for: key)
    }
    func set(_ data: Data, for key: String) throws {
        writes += 1
        try inner.set(data, for: key)
    }
    func delete(_ key: String) throws {
        writes += 1
        try inner.delete(key)
    }
}
