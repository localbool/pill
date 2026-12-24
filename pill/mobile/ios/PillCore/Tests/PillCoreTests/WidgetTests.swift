// The widgets' shared rules against `pill/mobile/test-vectors/widget-vectors.json`, the vectors the web client and
// Android check too: links (notification links unchanged, widget links, the builders), `shortAgo`, count sizes and
// snapshot reading.

import Foundation
import XCTest
@testable import PillCore

private let widgetVectorsURL = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .appendingPathComponent("test-vectors/widget-vectors.json")

private func widgetVectors() throws -> [String: Any] {
    let object = try JSONSerialization.jsonObject(with: Data(contentsOf: widgetVectorsURL))
    return try XCTUnwrap(object as? [String: Any])
}

private func list(_ v: [String: Any], _ key: String) throws -> [[String: Any]] {
    try XCTUnwrap(v[key] as? [[String: Any]], "no \(key) in the vectors")
}

private func number(_ any: Any?) -> Double? {
    (any as? NSNumber)?.doubleValue
}

final class WidgetTests: XCTestCase {
    func testLinks() throws {
        let links = try list(widgetVectors(), "links")
        XCTAssertGreaterThan(links.count, 40)
        for l in links {
            let raw = try XCTUnwrap(l["raw"] as? String)
            XCTAssertEqual(DeepLink.isNotificationLink(raw), l["notification"] as? Bool, "notification: \(raw)")
            XCTAssertEqual(DeepLink.isWidgetLink(raw), l["widget"] as? Bool, "widget: \(raw)")
        }
    }

    /// Each widget target built from its parts is a widget link, and the canonical spellings come out exactly.
    func testBuildersRoundTrip() throws {
        var built = 0
        for l in try list(widgetVectors(), "links") {
            guard l["widget"] as? Bool == true, let t = l["target"] as? [String: Any], let kind = t["kind"] as? String else { continue }
            let id = t["id"] as? String ?? ""
            let project = t["project"] as? String
            let link: String?
            switch kind {
            case "inboxList": link = WidgetLink.inboxList
            case "home": link = WidgetLink.home
            case "project": link = WidgetLink.project(id)
            case "new": link = WidgetLink.newThread(project: project)
            case "inbox": link = WidgetLink.ask(id, project: project)
            case "thread": link = WidgetLink.thread(id, project: project)
            case "discussion": link = WidgetLink.thread(id, project: project, discussion: true)
            default: continue
            }
            let out = try XCTUnwrap(link, "built nothing for \(t)")
            XCTAssertTrue(DeepLink.isWidgetLink(out), out)
            let raw = try XCTUnwrap(l["raw"] as? String)
            if raw == raw.lowercased(), !raw.hasSuffix("/") { XCTAssertEqual(out, raw) }
            built += 1
        }
        XCTAssertGreaterThanOrEqual(built, 12)
    }

    func testBuildersRefuseUnsafeIds() {
        XCTAssertNil(WidgetLink.project("../x"))
        XCTAssertNil(WidgetLink.project("_x"))
        XCTAssertNil(WidgetLink.ask("ask_1", project: "a b"))
        XCTAssertNil(WidgetLink.thread("", project: "prj_1"))
        XCTAssertNil(WidgetLink.newThread(project: "prj/1"))
        XCTAssertEqual(WidgetLink.newThread(project: nil), "pill://new")
        XCTAssertEqual(WidgetLink.lane(""), "pill://home")
        XCTAssertEqual(WidgetLink.lane("prj_1"), "pill://project/prj_1")
        XCTAssertFalse(DeepLink.isWidgetLink("pill://debug-widgets-preview?theme=dark"))
    }

    /// No bare `pill://dictate`: a widget's Dictate is a trusted native handoff, and no widget link is a Shortcut's.
    func testNoBareDictateAndNoIntentLinkIsAWidgetLink() {
        for link in ["pill://dictate", "pill://dictate?project=prj_1", "PILL://DICTATE", "pill://dictate/"] {
            XCTAssertFalse(DeepLink.isWidgetLink(link), link)
            XCTAssertFalse(DeepLink.isNotificationLink(link), link)
        }
        for link in ["pill://intent/dictate", "pill://intent/dictate?project=prj_1", "pill://intent/ask", "pill://intent/inbox", "pill://share", "pill://pair?relay=https://pill.link&hub=x"] {
            XCTAssertFalse(DeepLink.isWidgetLink(link), link)
        }
    }

    func testShortAgo() throws {
        let v = try widgetVectors()
        let cases = try list(v, "shortAgo")
        XCTAssertGreaterThan(cases.count, 20)
        for c in cases {
            let at = try XCTUnwrap(number(c["at"]))
            let now = try XCTUnwrap(number(c["now"]))
            XCTAssertEqual(WidgetShortAgo.string(at: at, now: now), c["out"] as? String, "at \(at) now \(now)")
        }
        XCTAssertEqual(WidgetShortAgo.string(at: nil, now: 1), "")
        XCTAssertEqual(WidgetShortAgo.string(at: .nan, now: 1), "")
    }

    func testCountSizes() throws {
        let cases = try list(widgetVectors(), "countSize")
        XCTAssertFalse(cases.isEmpty)
        for c in cases {
            let family = try XCTUnwrap(WidgetCount.Family(rawValue: try XCTUnwrap(c["family"] as? String)))
            let n = Int(try XCTUnwrap(number(c["count"])))
            XCTAssertEqual(WidgetCount.text(n), c["text"] as? String, "\(family) \(n)")
            XCTAssertEqual(WidgetCount.size(family, n), number(c["size"]), "\(family) \(n)")
        }
    }

    func testSnapshots() throws {
        for c in try list(widgetVectors(), "snapshots") {
            let name = c["name"] as? String ?? "?"
            let json = try XCTUnwrap(c["json"] as? String)
            let decoded = WidgetSnapshot.decode(json)
            guard let expect = c["expect"] as? [String: Any] else {
                XCTAssertNil(decoded, name)
                continue
            }
            let s = try XCTUnwrap(decoded, name)
            XCTAssertEqual(s.paired, expect["paired"] as? Bool, name)
            let counts: [(String, Int)] = [
                ("waiting", s.inbox.waitingCount), ("blocking", s.inbox.blockingCount), ("notices", s.inbox.noticesCount),
                ("asks", s.inbox.asks.count), ("running", s.running.runningCount), ("queued", s.running.queuedCount),
                ("lanes", s.running.byProject.count), ("threads", s.running.threads.count), ("projects", s.capture.projects.count),
            ]
            for (key, got) in counts { XCTAssertEqual(Double(got), number(expect[key]), "\(name): \(key)") }
            XCTAssertEqual(s.redacted, try XCTUnwrap(expect["redacted"] as? Bool, "\(name): redacted"), name)
            // Times, when the vector names them, as whole milliseconds (2^63 - 1 is the maximum).
            let times: [(String, Double?)] = [
                ("updatedAt", s.updatedAt), ("firstAskRaisedAt", s.inbox.asks.first?.raisedAt),
                ("secondAskRaisedAt", s.inbox.asks.dropFirst().first?.raisedAt), ("firstThreadStartedAt", s.running.threads.first?.startedAt),
            ]
            for (key, got) in times {
                guard let want = expect[key] as? NSNumber else { continue }
                XCTAssertEqual(got.map(WidgetSnapshot.millis), want.int64Value, "\(name): \(key)")
            }
            XCTAssertEqual(s.capture.defaultProjectId, expect["defaultProjectId"] as? String, name)
            XCTAssertEqual(s.inbox.asks.first?.title, expect["firstAskTitle"] as? String, name)
            // Written back and read again, the sanitized form is the same snapshot.
            XCTAssertEqual(WidgetSnapshot.decode(s.encoded()), s, "\(name): round trip")
        }
    }

    func testTimesNeverTrap() {
        XCTAssertEqual(WidgetSnapshot.millis(.nan), 0)
        XCTAssertEqual(WidgetSnapshot.millis(-5), 0)
        XCTAssertEqual(WidgetSnapshot.millis(.infinity), Int64.max)
        XCTAssertEqual(WidgetSnapshot.millis(1e300), Int64.max)
        XCTAssertEqual(WidgetSnapshot.millis(1797790680000.9), 1_797_790_680_000)
        let huge = WidgetSnapshot.decode(#"{"v":1,"updatedAt":1e400,"inbox":{"asks":[{"id":"a","title":"","raisedAt":-1e400,"blocking":false}]}}"#)
        XCTAssertEqual(huge.map { WidgetSnapshot.millis($0.updatedAt) }, Int64.max)
        XCTAssertEqual(huge?.inbox.asks.first?.raisedAt, 0)
        XCTAssertEqual(huge?.inbox.asks.first?.title, "")
        XCTAssertNotNil(huge.map { WidgetSnapshot.decode($0.encoded()) })
    }

    func testNotPairedIsShownEmpty() throws {
        // Signed out (or written mid sign-out): whatever the file holds, the widget draws nothing of it.
        let stale = try XCTUnwrap(WidgetSnapshot.decode(#"{"v":1,"paired":false,"inbox":{"waitingCount":3,"asks":[{"id":"a","title":"Secret ask","raisedAt":5,"blocking":true}]},"running":{"runningCount":2,"threads":[{"id":"t","title":"Old thread","startedAt":5,"isDiscussion":false}]},"capture":{"defaultProjectId":"p","projects":[{"id":"p","name":"Old project"}]}}"#))
        XCTAssertFalse(stale.paired)
        XCTAssertEqual(stale.shown, WidgetSnapshot.empty)
        XCTAssertEqual(stale.shown.inbox.asks.count, 0)
        XCTAssertEqual(stale.shown.running.threads.count, 0)
        XCTAssertEqual(stale.shown.capture.projects.count, 0)
        XCTAssertEqual(stale.shown.captureDestination(chosen: "p").name, "Assistant")
        // Paired: shown as it is.
        var paired = stale
        paired.paired = true
        XCTAssertEqual(paired.shown, paired)
    }

    func testRedactedKeepsBlankEntries() throws {
        let s = try XCTUnwrap(WidgetSnapshot.decode(#"{"v":1,"redacted":true,"running":{"byProject":[{"projectId":"","projectName":"","count":2}],"threads":[{"id":"t","title":"","startedAt":5,"isDiscussion":false}]},"capture":{"defaultProjectId":"p","projects":[{"id":"p","name":""}]}}"#))
        XCTAssertTrue(s.redacted)
        XCTAssertEqual(s.running.byProject.count, 1)
        XCTAssertEqual(s.running.threads.count, 1)
        XCTAssertEqual(s.capture.projects.first?.name, "")
        XCTAssertEqual(s.captureDestination(chosen: nil).name, "Project")
        XCTAssertEqual(WidgetSnapshot.decode(s.encoded()), s)
        XCTAssertEqual(WidgetSnapshot.decode(#"{"redacted":"yes"}"#)?.redacted, false)
        XCTAssertEqual(WidgetSnapshot.jsTrim("\u{FEFF} a \u{2028}"), "a")
        XCTAssertEqual(WidgetSnapshot.decode(#"{"running":{"byProject":[{"projectId":" prj ","projectName":"x","count":1}]}}"#)?.running.byProject.count, 0)
    }

    func testCaptureDestination() throws {
        let busy = try XCTUnwrap(try list(widgetVectors(), "snapshots").first { $0["name"] as? String == "busy" })
        let s = try XCTUnwrap(WidgetSnapshot.decode(try XCTUnwrap(busy["json"] as? String)))
        XCTAssertEqual(s.captureDestination(chosen: nil).projectId, "prj_pill")
        XCTAssertEqual(s.captureDestination(chosen: nil).label, "New discussion")
        XCTAssertEqual(s.captureDestination(chosen: "prj_site").name, "pill.dev site")
        XCTAssertEqual(s.captureDestination(chosen: "prj_gone").projectId, "prj_pill")
        XCTAssertEqual(s.captureDestination(chosen: "assistant"), .assistant(name: "Assistant"))
        XCTAssertEqual(s.captureDestination(chosen: "assistant").label, "New thread")
        XCTAssertEqual(WidgetSnapshot.empty.captureDestination(chosen: nil), .assistant(name: "Assistant"))
    }

    func testSnapshotFileRoundTrip() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("pill-widgets-test-\(UUID().uuidString)")
        let url = dir.appendingPathComponent("pill-widgets/snapshot.json")
        defer { try? FileManager.default.removeItem(at: dir) }
        let s = WidgetSnapshot(paired: true, updatedAt: 5, inbox: .init(waitingCount: 2, asks: [.init(id: "ask_1", title: "Hi", raisedAt: 4, blocking: true)]))
        XCTAssertTrue(WidgetSnapshotFile.write(s, to: url))
        XCTAssertEqual(WidgetSnapshotFile.read(at: url), s)
        XCTAssertTrue(WidgetSnapshotFile.clear(at: url))
        XCTAssertNil(WidgetSnapshotFile.read(at: url))
        XCTAssertTrue(WidgetSnapshotFile.clear(at: url))
    }

    func testWords() {
        XCTAssertEqual(WidgetWords.meta("pill", nil, " ", "Writer"), "pill, Writer")
        XCTAssertEqual(WidgetWords.initial(" site"), "S")
        XCTAssertEqual(WidgetWords.initial(""), "?")
        XCTAssertEqual(WidgetWords.glyphAsset("briefcase"), "GlyphBriefcase")
        XCTAssertNil(WidgetWords.glyphAsset("rocket"))
        XCTAssertEqual(WidgetSnapshot.capped(String(repeating: "a", count: 120)).count, 120)
        XCTAssertEqual(WidgetSnapshot.capped(String(repeating: "a", count: 121)), String(repeating: "a", count: 119) + "\u{2026}")
    }
}
