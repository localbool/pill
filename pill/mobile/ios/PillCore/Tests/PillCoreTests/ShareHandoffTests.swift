import Foundation
import PillCore
import XCTest

// Wave N6: staged share files, synced share targets, App Intent handoffs, and the share's destination and files.

final class ShareFileStoreTests: XCTestCase {
    private var container: URL!

    override func setUpWithError() throws {
        container = FileManager.default.temporaryDirectory.appendingPathComponent("pill-share-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: container, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: container)
    }

    private func source(_ name: String, bytes: Int, fill: UInt8 = 0x61) throws -> URL {
        let url = container.appendingPathComponent("src-\(UUID().uuidString)-\(name)")
        try Data(repeating: fill, count: bytes).write(to: url)
        return url
    }

    func testStagesReadsBackInChunksAndReleases() throws {
        let store = ShareFileStore(container: container)
        var bytes = Data()
        for i in 0..<(200 * 1024) { bytes.append(UInt8(i % 251)) }
        let src = container.appendingPathComponent("src.pdf")
        try bytes.write(to: src)
        let staged = try store.stage([.init(src, name: "../../etc/Report.pdf", mime: "application/pdf")])
        let batch = try XCTUnwrap(staged.batchId)
        XCTAssertTrue(ShareFileStore.isUUID(batch))
        XCTAssertEqual(staged.skipped, 0)
        let file = try XCTUnwrap(staged.files.first)
        XCTAssertEqual(file.name, "Report.pdf")
        XCTAssertEqual(file.mime, "application/pdf")
        XCTAssertEqual(file.size, Int64(bytes.count))
        XCTAssertTrue(ShareFileStore.isUUID(file.id))

        var read = Data()
        var offset: Int64 = 0
        var eof = false
        while !eof {
            let chunk = try store.readChunk(batchId: batch, id: file.id, offset: offset, length: 64 * 1024)
            XCTAssertEqual(chunk.size, Int64(bytes.count))
            read.append(chunk.data)
            offset += Int64(chunk.data.count)
            eof = chunk.eof
        }
        XCTAssertEqual(read, bytes)
        // Past the end: nothing, at its end.
        let after = try store.readChunk(batchId: batch, id: file.id, offset: offset + 10, length: 10)
        XCTAssertTrue(after.eof)
        XCTAssertTrue(after.data.isEmpty)

        try store.release(batchId: batch)
        XCTAssertThrowsError(try store.readChunk(batchId: batch, id: file.id, offset: 0, length: 10)) { XCTAssertEqual($0 as? ShareFileError, .notFound) }
        // Releasing again is fine.
        XCTAssertNoThrow(try store.release(batchId: batch))
    }

    func testRefusesIdsThatAreNotUUIDsAndLengthsOutOfRange() throws {
        let store = ShareFileStore(container: container)
        let staged = try store.stage([.init(try source("a.txt", bytes: 10), name: "a.txt", mime: "text/plain")])
        let batch = try XCTUnwrap(staged.batchId)
        let id = staged.files[0].id
        for (b, f) in [("../x", id), (batch, "../../a"), (batch.uppercased(), id), (batch, id + "x"), ("", id)] {
            XCTAssertThrowsError(try store.readChunk(batchId: b, id: f, offset: 0, length: 10), "\(b) \(f)") { XCTAssertEqual($0 as? ShareFileError, .badValue) }
        }
        for length in [0, -1, ShareFileStore.maxReadChunk + 1] {
            XCTAssertThrowsError(try store.readChunk(batchId: batch, id: id, offset: 0, length: length)) { XCTAssertEqual($0 as? ShareFileError, .badValue) }
        }
        XCTAssertThrowsError(try store.readChunk(batchId: batch, id: id, offset: -1, length: 10)) { XCTAssertEqual($0 as? ShareFileError, .badValue) }
        XCTAssertThrowsError(try store.readChunk(batchId: batch, id: UUID().uuidString.lowercased(), offset: 0, length: 10)) { XCTAssertEqual($0 as? ShareFileError, .notFound) }
        XCTAssertThrowsError(try store.release(batchId: "../..")) { XCTAssertEqual($0 as? ShareFileError, .badValue) }
    }

    func testCapsFilesPerBatchAndSkipsTheRest() throws {
        let store = ShareFileStore(container: container)
        var sources: [ShareFileStore.Source] = []
        for i in 0..<12 { sources.append(.init(try source("f\(i).txt", bytes: 4), name: "f\(i).txt", mime: "text/plain")) }
        let staged = try store.stage(sources)
        XCTAssertEqual(staged.files.count, ShareFileStore.maxFiles)
        XCTAssertEqual(staged.skipped, 2)
    }

    func testAFileOverTheCapIsSkippedAndAnEmptyBatchLeavesNothing() throws {
        let store = ShareFileStore(container: container)
        // A sparse file just over 50 MiB: its size is read before anything is copied.
        let big = container.appendingPathComponent("big.bin")
        XCTAssertTrue(FileManager.default.createFile(atPath: big.path, contents: nil))
        let handle = try FileHandle(forWritingTo: big)
        try handle.truncate(atOffset: UInt64(ShareFileStore.maxFileBytes + 1))
        try handle.close()
        let staged = try store.stage([.init(big, name: "big.bin")])
        XCTAssertNil(staged.batchId)
        XCTAssertEqual(staged.skipped, 1)
        let left = (try? FileManager.default.contentsOfDirectory(atPath: store.root.path)) ?? []
        XCTAssertEqual(left, [])
    }

    func testAMissingSourceIsSkipped() throws {
        let store = ShareFileStore(container: container)
        let staged = try store.stage([.init(container.appendingPathComponent("gone.pdf"), name: "gone.pdf", mime: "application/pdf")])
        XCTAssertNil(staged.batchId)
        XCTAssertEqual(staged.skipped, 1)
    }

    func testSweepsBatchesOlderThanAnHour() throws {
        let store = ShareFileStore(container: container)
        let old = try store.stage([.init(try source("o.txt", bytes: 3), name: "o.txt")])
        let fresh = try store.stage([.init(try source("n.txt", bytes: 3), name: "n.txt")])
        let oldDir = store.root.appendingPathComponent(try XCTUnwrap(old.batchId)).path
        try FileManager.default.setAttributes([.modificationDate: Date().addingTimeInterval(-2 * 3600)], ofItemAtPath: oldDir)
        store.sweep()
        XCTAssertFalse(FileManager.default.fileExists(atPath: oldDir))
        XCTAssertTrue(FileManager.default.fileExists(atPath: store.root.appendingPathComponent(try XCTUnwrap(fresh.batchId)).path))
    }

    func testTheWaitingSharesBatchIsKeptADayOthersAnHour() throws {
        let store = ShareFileStore(container: container)
        let waiting = try XCTUnwrap(try store.stage([.init(try source("w.txt", bytes: 3), name: "w.txt")]).batchId)
        let orphan = try XCTUnwrap(try store.stage([.init(try source("o.txt", bytes: 3), name: "o.txt")]).batchId)
        let ancient = try XCTUnwrap(try store.stage([.init(try source("a.txt", bytes: 3), name: "a.txt")]).batchId)
        let fm = FileManager.default
        for (id, age) in [(waiting, 3.0 * 3600), (orphan, 3.0 * 3600), (ancient, ShareFileStore.keptStaleAfter + 60)] {
            try fm.setAttributes([.modificationDate: Date().addingTimeInterval(-age)], ofItemAtPath: store.root.appendingPathComponent(id).path)
        }
        // The batch a share still waiting names, read from the Keychain without taking the share.
        let keychain = MemoryStore()
        try PendingShare(text: "t", batchId: waiting, files: [SharedFile(id: "223e4567-e89b-12d3-a456-426614174000", name: "w.txt", mime: "text/plain", size: 3)]).save(to: keychain)
        let keeping = PendingShare.waitingBatch(in: keychain)
        XCTAssertEqual(keeping, [waiting])
        XCTAssertNotNil(PendingShare.peek(in: keychain), "peeked, never taken")
        store.sweep(keeping: keeping.union([ancient]))
        XCTAssertTrue(fm.fileExists(atPath: store.root.appendingPathComponent(waiting).path), "a share opened hours later keeps its files")
        XCTAssertFalse(fm.fileExists(atPath: store.root.appendingPathComponent(orphan).path))
        XCTAssertFalse(fm.fileExists(atPath: store.root.appendingPathComponent(ancient).path), "a day at most")
        XCTAssertEqual(PendingShare.waitingBatch(in: MemoryStore()), [])
    }

    func testASaveOverAWaitingShareLetsItsFilesGoAndSignOutForgetsBoth() throws {
        let store = ShareFileStore(container: container)
        let keychain = MemoryStore()
        try keychain.set("x", for: ShareInbox.hubTokenKey)
        let first = try store.stage([.init(try source("1.txt", bytes: 3), name: "1.txt")])
        let second = try store.stage([.init(try source("2.txt", bytes: 3), name: "2.txt")])
        let firstId = try XCTUnwrap(first.batchId), secondId = try XCTUnwrap(second.batchId)
        XCTAssertEqual(ShareInbox.save(PendingShare(text: "a", batchId: firstId, files: first.files), store: keychain, files: store), .saved)
        XCTAssertEqual(ShareInbox.save(PendingShare(text: "b", batchId: secondId, files: second.files), store: keychain, files: store), .saved)
        XCTAssertFalse(FileManager.default.fileExists(atPath: store.root.appendingPathComponent(firstId).path), "the replaced share's files go")
        XCTAssertTrue(FileManager.default.fileExists(atPath: store.root.appendingPathComponent(secondId).path))
        // The same batch saved again (a note changed) is kept.
        XCTAssertEqual(ShareInbox.save(PendingShare(text: "c", batchId: secondId, files: second.files), store: keychain, files: store), .saved)
        XCTAssertTrue(FileManager.default.fileExists(atPath: store.root.appendingPathComponent(secondId).path))
        PendingShare.discard(from: keychain, files: store)
        XCTAssertNil(PendingShare.peek(in: keychain), "signed out: the share is gone")
        XCTAssertFalse(FileManager.default.fileExists(atPath: store.root.appendingPathComponent(secondId).path), "and its files")
    }

    func testLongCJKAndEmojiNamesStayWithinAFileSystemsBytes() throws {
        for raw in [String(repeating: "報告書", count: 80) + ".pdf", String(repeating: "😀", count: 100) + ".heic", String(repeating: "한국어파일이름", count: 30), String(repeating: "x", count: 400) + ".m4a"] {
            let name = ShareFileStore.cleanName(raw)
            XCTAssertLessThanOrEqual(name.utf8.count, ShareFileStore.maxNameBytes, name)
            XCTAssertLessThanOrEqual(("123e4567-e89b-12d3-a456-426614174000-" + name).utf8.count, 255)
            XCTAssertEqual(ShareFileStore.cleanName(name), name, "cleaned once is cleaned")
        }
        XCTAssertTrue(ShareFileStore.cleanName(String(repeating: "報告書", count: 80) + ".pdf").hasSuffix(".pdf"))
        XCTAssertTrue(ShareFileStore.cleanName(String(repeating: "😀", count: 100) + ".heic").hasSuffix(".heic"))
        // Staged with such a name, the file is really written, and its metadata survives the Keychain's checks.
        let store = ShareFileStore(container: container)
        let staged = try store.stage([.init(try source("cjk.pdf", bytes: 3), name: String(repeating: "報告書", count: 80) + ".pdf", mime: "application/pdf")])
        let batch = try XCTUnwrap(staged.batchId)
        XCTAssertEqual(PendingShare(batchId: batch, files: staged.files).files?.count, 1)
    }

    func testCleanNameAndMime() {
        XCTAssertEqual(ShareFileStore.cleanName("/a/b/Photo.HEIC"), "Photo.HEIC")
        XCTAssertEqual(ShareFileStore.cleanName("..\\secret"), "secret")
        XCTAssertEqual(ShareFileStore.cleanName(".hidden"), "hidden")
        XCTAssertEqual(ShareFileStore.cleanName("a<b>:c?.txt"), "a_b__c_.txt")
        XCTAssertEqual(ShareFileStore.cleanName("evil\u{202E}fdp.exe"), "evilfdp.exe")
        XCTAssertEqual(ShareFileStore.cleanName("   "), "file")
        let long = String(repeating: "x", count: 300) + ".pdf"
        XCTAssertEqual(ShareFileStore.cleanName(long).count, ShareFileStore.maxNameCharacters)
        XCTAssertTrue(ShareFileStore.cleanName(long).hasSuffix(".pdf"))
        XCTAssertEqual(ShareFileStore.cleanMime("Image/JPEG"), "image/jpeg")
        XCTAssertEqual(ShareFileStore.cleanMime("text/plain; charset=utf-8"), "application/octet-stream")
        XCTAssertEqual(ShareFileStore.cleanMime(nil), "application/octet-stream")
        XCTAssertTrue(ShareFileStore.isUUID("123e4567-e89b-12d3-a456-426614174000"))
        XCTAssertFalse(ShareFileStore.isUUID("123E4567-E89B-12D3-A456-426614174000"))
    }
}

final class ShareTargetsTests: XCTestCase {
    func testValidatesSavesLoadsAndClears() throws {
        let store = MemoryStore()
        XCTAssertNil(ShareTargets.load(from: store))
        let targets = ShareTargets(
            assistantName: "  Robo  ",
            projects: [
                .init(id: "prj_1", name: "  Pill  "),
                .init(id: "../x", name: "Bad"),
                .init(id: "prj_2", name: "   "),
                .init(id: "prj_1", name: "Again"),
                .init(id: "prj_3", name: String(repeating: "n", count: 200)),
            ],
            updatedAt: 42
        )
        XCTAssertEqual(targets.assistantName, "Robo")
        XCTAssertEqual(targets.projects.map(\.id), ["prj_1", "prj_3"])
        XCTAssertEqual(targets.projects[0].name, "Pill")
        XCTAssertEqual(targets.projects[1].name.count, ShareTargets.maxName)
        XCTAssertEqual(targets.destinations.first, .assistant)
        try targets.save(to: store)
        XCTAssertEqual(ShareTargets.load(from: store), targets)
        try ShareTargets.clear(from: store)
        XCTAssertNil(ShareTargets.load(from: store))
    }

    func testAGlyphIsKeptOnlyWhenTheAppDrawsIt() throws {
        XCTAssertEqual(ShareTargets.glyphs.count, 22)
        let targets = ShareTargets(
            assistantName: nil,
            projects: [.init(id: "prj_1", name: "Design System", glyph: "star"), .init(id: "prj_2", name: "Two", glyph: "unicorn"), .init(id: "prj_3", name: "Three")],
            updatedAt: 1
        )
        XCTAssertEqual(targets.projects.map(\.glyph), ["star", nil, nil], "an unknown name is dropped")
        XCTAssertEqual(targets.glyph(of: .project(id: "prj_1", name: nil)), "star")
        XCTAssertNil(targets.glyph(of: .assistant))
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(targets)) as? [String: Any])
        XCTAssertEqual((json["projects"] as? [[String: String]])?.first, ["id": "prj_1", "name": "Design System", "glyph": "star"])
        XCTAssertEqual(try JSONDecoder().decode(ShareTargets.self, from: JSONEncoder().encode(targets)), targets, "round trip")
        // Synced before glyphs were, or by a newer app with a glyph this build cannot draw: still read.
        let old = Data(#"{"assistantName":"A","projects":[{"id":"prj_1","name":"One"},{"id":"prj_2","name":"Two","glyph":"rocket"},{"id":"prj_3","name":"Three","glyph":7}],"updatedAt":3}"#.utf8)
        let read = try JSONDecoder().decode(ShareTargets.self, from: old)
        XCTAssertEqual(read.projects.map(\.name), ["One", "Two", "Three"])
        XCTAssertEqual(read.projects.map(\.glyph), [nil, nil, nil])
    }

    func testRecentsAreNewestFirstAtMostEightAndNeverTheAssistant() throws {
        let store = MemoryStore()
        XCTAssertEqual(ShareRecents.load(from: store).ids, [])
        try ShareRecents.record(.assistant, in: store)
        XCTAssertEqual(ShareRecents.load(from: store).ids, [], "the Assistant is never kept")
        for i in 0..<10 { try ShareRecents.record(.project(id: "prj_\(i)", name: nil), in: store) }
        try ShareRecents.record(.project(id: "prj_5", name: nil), in: store)
        XCTAssertEqual(ShareRecents.load(from: store).ids, ["prj_5", "prj_9", "prj_8", "prj_7", "prj_6", "prj_4", "prj_3", "prj_2"])
        XCTAssertEqual(ShareRecents(ids: ["../x", "prj_1", "prj_1"]).ids, ["prj_1"], "unsafe ids and repeats dropped")
        XCTAssertEqual(PillKeys.shareRecents, "share.recents")
        XCTAssertFalse(PillKeys.isWebKey(PillKeys.shareRecents), "native only")
        try ShareRecents.clear(from: store)
        XCTAssertEqual(ShareRecents.load(from: store).ids, [])
    }

    func testTheGridShowsAtMostThreeRows() {
        func targets(_ n: Int) -> ShareTargets {
            ShareTargets(assistantName: nil, projects: (0..<n).map { .init(id: "prj_\($0)", name: "P\($0)") }, updatedAt: 0)
        }
        let ids = { (g: SharePlaces.Grid) in g.projects.map(\.id) }
        // 1 place: nothing; 2 to 6: all, as built.
        XCTAssertTrue(SharePlaces.grid(targets: targets(0), recents: [], picked: nil, oneColumn: false).hidden)
        let five = SharePlaces.grid(targets: targets(5), recents: ["prj_4"], picked: nil, oneColumn: false)
        XCTAssertEqual(ids(five), ["prj_0", "prj_1", "prj_2", "prj_3", "prj_4"], "up to six places keep the app's order")
        XCTAssertFalse(five.showsAllProjects)
        // 7 places: the Assistant, four projects, All projects.
        let six = SharePlaces.grid(targets: targets(6), recents: [], picked: nil, oneColumn: false)
        XCTAssertEqual(ids(six), ["prj_0", "prj_1", "prj_2", "prj_3"])
        XCTAssertTrue(six.showsAllProjects)
        // Picked from the list first, then recents (newest first, gone ids skipped), then the app's order; each once.
        let fifty = SharePlaces.grid(targets: targets(50), recents: ["prj_7", "prj_gone", "prj_40", "prj_7"], picked: "prj_37", oneColumn: false)
        XCTAssertEqual(ids(fifty), ["prj_37", "prj_7", "prj_40", "prj_0"])
        XCTAssertEqual(ids(SharePlaces.grid(targets: targets(50), recents: ["prj_37"], picked: "prj_37", oneColumn: false)), ["prj_37", "prj_0", "prj_1", "prj_2"])
        // One column: up to four places all; five or more, two projects and All projects.
        XCTAssertEqual(ids(SharePlaces.grid(targets: targets(3), recents: [], picked: nil, oneColumn: true)), ["prj_0", "prj_1", "prj_2"])
        let big = SharePlaces.grid(targets: targets(4), recents: ["prj_3"], picked: nil, oneColumn: true)
        XCTAssertEqual(ids(big), ["prj_3", "prj_0"])
        XCTAssertTrue(big.showsAllProjects)
    }

    func testSearchMatchesAnywhereIgnoringCaseAccentsAndOuterSpaces() {
        XCTAssertTrue(SharePlaces.matches("Sales Ops", "ops"))
        XCTAssertTrue(SharePlaces.matches("Café Résumé", "  cafe RESUME "))
        XCTAssertTrue(SharePlaces.matches("Anything", "   "), "nothing typed matches all")
        XCTAssertFalse(SharePlaces.matches("Zebra Ops", "zzz"))
        let projects = ["Sales Ops", "People Ops", "Pill", "Zebra Ops"].enumerated().map { ShareTargets.Project(id: "prj_\($0.offset)", name: $0.element) }
        XCTAssertEqual(SharePlaces.filter(projects, "OPS").map(\.name), ["Sales Ops", "People Ops", "Zebra Ops"], "the app's order")
    }

    func testAtMostTwoHundredProjectsAndADefaultAssistant() {
        let many = (0..<250).map { ShareTargets.Project(id: "prj_\($0)", name: "P\($0)") }
        let targets = ShareTargets(assistantName: nil, projects: many, updatedAt: 0)
        XCTAssertEqual(targets.projects.count, ShareTargets.maxProjects)
        XCTAssertEqual(targets.assistantName, "Assistant")
    }

    func testTheJSONIsTheContracts() throws {
        let targets = ShareTargets(assistantName: "A", projects: [.init(id: "prj_1", name: "One")], updatedAt: 7)
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(targets)) as? [String: Any])
        XCTAssertEqual(json["assistantName"] as? String, "A")
        XCTAssertEqual(json["updatedAt"] as? Int, 7)
        XCTAssertEqual((json["projects"] as? [[String: String]])?.first, ["id": "prj_1", "name": "One"], "no glyph, no key")
        XCTAssertEqual(PillKeys.shareTargets, "share.targets")
        XCTAssertFalse(PillKeys.isWebKey(PillKeys.shareTargets))
        XCTAssertFalse(PillKeys.isWebKey(PillKeys.shareIntent))
    }
}

final class IntentHandoffTests: XCTestCase {
    func testTakenOnceWithinFiveMinutes() throws {
        let store = MemoryStore()
        let handoff = IntentHandoff(action: .ask, prompt: "  Plan my week  ", destination: .project(id: "prj_1", name: "Pill"), createdAt: 1_000)
        XCTAssertEqual(handoff.prompt, "Plan my week")
        try handoff.save(to: store)
        XCTAssertEqual(try IntentHandoff.take(from: store, now: 1_000 + 60_000), handoff)
        XCTAssertNil(try IntentHandoff.take(from: store, now: 1_000 + 60_000))
    }

    func testAStaleOneIsDropped() throws {
        let store = MemoryStore()
        try IntentHandoff(action: .dictate, createdAt: 0).save(to: store)
        XCTAssertNil(try IntentHandoff.take(from: store, now: IntentHandoff.ttlMs + 1))
        XCTAssertNil(try store.data(for: PillKeys.shareIntent), "taken even when stale")
        try IntentHandoff(action: .dictate, createdAt: 10 * 60_000).save(to: store)
        XCTAssertNil(try IntentHandoff.take(from: store, now: 0), "stamped well ahead of the clock")
    }

    func testAReadThatThrowsStillDeletesTheHandoff() throws {
        final class FailingRead: SecureStore {
            let inner = MemoryStore()
            struct Busy: Error {}
            func data(for key: String) throws -> Data? { throw Busy() }
            func set(_ data: Data, for key: String) throws { try inner.set(data, for: key) }
            func delete(_ key: String) throws { try inner.delete(key) }
        }
        let store = FailingRead()
        try IntentHandoff(action: .dictate, createdAt: 0).save(to: store)
        XCTAssertNotNil(try store.inner.data(for: PillKeys.shareIntent))
        XCTAssertThrowsError(try IntentHandoff.take(from: store, now: 0))
        XCTAssertNil(try store.inner.data(for: PillKeys.shareIntent), "deleted though the read threw")
    }

    func testTheLinkNeverCarriesThePrompt() {
        XCTAssertEqual(IntentHandoff(action: .ask, prompt: "secret words", createdAt: 0).link, "pill://intent/ask")
        XCTAssertEqual(IntentHandoff(action: .ask, destination: .project(id: "prj_1", name: "P"), createdAt: 0).link, "pill://intent/ask?project=prj_1")
        XCTAssertEqual(IntentHandoff(action: .dictate, destination: .project(id: "prj_2", name: nil), createdAt: 0).link, "pill://intent/dictate?project=prj_2")
        XCTAssertEqual(IntentHandoff(action: .dictate, destination: .assistant, createdAt: 0).link, "pill://intent/dictate")
        XCTAssertEqual(IntentHandoff(action: .inbox, destination: .project(id: "prj_1", name: nil), createdAt: 0).link, "pill://intent/inbox")
        // Only Ask keeps a prompt; Inbox no destination.
        XCTAssertNil(IntentHandoff(action: .dictate, prompt: "x", createdAt: 0).prompt)
        XCTAssertNil(IntentHandoff(action: .inbox, destination: .assistant, createdAt: 0).destination)
    }

    func testTheDictionaryIsTheContracts() {
        let d = IntentHandoff(action: .ask, prompt: "hi", destination: .project(id: "prj_1", name: "P"), createdAt: 0).dictionary
        XCTAssertEqual(d["action"] as? String, "ask")
        XCTAssertEqual(d["prompt"] as? String, "hi")
        XCTAssertEqual((d["destination"] as? [String: Any])?["id"] as? String, "prj_1")
        XCTAssertEqual((d["destination"] as? [String: Any])?["kind"] as? String, "project")
        XCTAssertNil(d["createdAt"])
    }

    /// A widget's Dictate leaves exactly its handoff's link (`PillWidgetOpenIntent`'s pending-link gate): read as the web
    /// app reads `pill://intent/dictate`, and nothing else, never an Ask's or the Inbox's.
    func testIsDictateLinkIsExactlyADictateHandoffsLink() {
        for link in [
            "pill://intent/dictate", "pill://intent/dictate?project=prj_1", "pill://intent/dictate/", "pill://intent/dictate/?project=prj_1",
            "PILL://INTENT/DICTATE", "Pill://Intent/Dictate?project=prj_1", "pill://intent/dictate?",
            IntentHandoff(action: .dictate, destination: .project(id: "prj_2", name: nil), createdAt: 0).link,
            IntentHandoff(action: .dictate, destination: .assistant, createdAt: 0).link,
        ] {
            XCTAssertTrue(IntentHandoff.isDictateLink(link), link)
        }
        for link in [
            "", "pill://dictate", "pill://dictate?project=prj_1", "pill://intent/ask", "pill://intent/ask?project=prj_1",
            "pill://intent/inbox", "pill://intent", "pill://intent/", "pill://intent/dictate/x", "pill://intent//dictate",
            "pill://intent/dictate#x", "pill://intent/dictate?project=prj_1#k=1", "pill://intent/dictate?project=",
            "pill://intent/dictate?project=../x", "pill://intent/dictate?project=a b", "pill://intent/dictate?project=a%20b",
            "pill://intent/dictate?project=a&project=b", "pill://intent/dictate?prompt=hi", "pill://intent/dictate?project=a&x=1",
            " pill://intent/dictate", "pill://intent/dictate ", "https://intent/dictate", "pill:/intent/dictate",
            "pill://share", "pill://pair?relay=https://pill.link&hub=x", "pill://new", "pill://intent/dİctate",
            "pill://intent/dictate?project=" + String(repeating: "a", count: 129),
        ] {
            XCTAssertFalse(IntentHandoff.isDictateLink(link), link)
        }
    }

    func testIntentAndShareLinksAreNeverNotificationLinks() {
        for link in ["pill://intent/ask", "pill://intent/dictate?project=prj_1", "pill://intent/inbox", "pill://intent/ask/", "pill://share"] {
            XCTAssertFalse(DeepLink.isNotificationLink(link), link)
        }
    }
}

final class PendingShareFilesTests: XCTestCase {
    private let batch = "123e4567-e89b-12d3-a456-426614174000"
    private let fileId = "223e4567-e89b-12d3-a456-426614174000"

    private func paired() throws -> MemoryStore {
        let store = MemoryStore()
        try store.set("x", for: ShareInbox.hubTokenKey)
        return store
    }

    func testFilesAndDestinationRoundTripAndCountAsContent() throws {
        let store = try paired()
        let file = SharedFile(id: fileId, name: "a.pdf", mime: "application/pdf", size: 12)
        let share = PendingShare(destination: .project(id: "prj_1", name: "Pill"), batchId: batch, files: [file])
        XCTAssertFalse(share.isEmpty)
        XCTAssertEqual(ShareInbox.save(share, store: store), .saved)
        let taken = try XCTUnwrap(try PendingShare.take(from: store))
        XCTAssertEqual(taken, share)
        let d = taken.dictionary
        XCTAssertEqual(d["batchId"] as? String, batch)
        XCTAssertEqual((d["files"] as? [[String: Any]])?.first?["size"] as? Int, 12)
        XCTAssertEqual((d["destination"] as? [String: Any])?["name"] as? String, "Pill")
    }

    func testAnOldShareStillReads() throws {
        let store = MemoryStore()
        try store.set(Data(#"{"title":"T","url":"https://a.example"}"#.utf8), for: PillKeys.pendingShare)
        XCTAssertEqual(try PendingShare.take(from: store), PendingShare(title: "T", url: "https://a.example"))
    }

    func testMalformedPartsAreDroppedNotTheShare() throws {
        let store = MemoryStore()
        let json = #"{"text":"t","destination":{"kind":"project","id":"../x"},"batchId":"nope","files":[{"id":"x","name":"a","mime":"b/c","size":1}]}"#
        try store.set(Data(json.utf8), for: PillKeys.pendingShare)
        let share = try XCTUnwrap(try PendingShare.take(from: store))
        XCTAssertEqual(share, PendingShare(text: "t"))
        XCTAssertNil(share.destination)
        XCTAssertNil(share.files)
        // Files without a valid batch are dropped; a batch without files too.
        XCTAssertNil(PendingShare(batchId: batch, files: []).batchId)
        XCTAssertNil(PendingShare(batchId: "x", files: [SharedFile(id: fileId, name: "a", mime: "a/b", size: 1)]).files)
        XCTAssertNil(PendingShare(batchId: batch, files: [SharedFile(id: fileId, name: "../a", mime: "a/b", size: 1)]).files)
    }

    func testNoteAndMessages() {
        XCTAssertEqual(ShareInbox.withNote(PendingShare(text: "quote"), note: " look ").text, "look\n\nquote")
        XCTAssertEqual(ShareInbox.withNote(PendingShare(url: "https://a"), note: "look").text, "look")
        XCTAssertEqual(ShareInbox.withNote(PendingShare(text: "quote"), note: "  ").text, "quote")
        XCTAssertEqual(ShareInbox.Outcome.saved.message(to: "Pill"), "Draft saved in Pill")
        XCTAssertEqual(ShareInbox.Outcome.saved.message(to: nil), "Draft saved")
        XCTAssertEqual(ShareInbox.saveTitle("Design System"), "Save draft in Design System")
        XCTAssertEqual(ShareInbox.placePart("Mobile"), " in Mobile")
        XCTAssertEqual(ShareInbox.Outcome.notPaired.detail, "Sign in to Pill, then share again.")
        XCTAssertEqual(ShareInbox.Outcome.empty.detail, "Pill takes photos, files, audio, links and text.")
        XCTAssertEqual(ShareInbox.Outcome.failed.detail, "Share it again.")
        XCTAssertEqual(ShareInbox.Outcome.filesUnavailable.detail, "Share a link or text instead.")
        XCTAssertNil(ShareInbox.Outcome.saved.detail)
        XCTAssertEqual(ShareInbox.Outcome.notPaired.message(to: "X"), "Pair Pill first")
        XCTAssertEqual(ShareInbox.Outcome.filesUnavailable.message, "Files unavailable")
        XCTAssertEqual(ShareInbox.Outcome.failed.message, "Couldn't save")
        // Only a save's card goes away by itself; every other stays, with Close.
        XCTAssertTrue(ShareInbox.Outcome.saved.dismissesItself)
        for outcome in [ShareInbox.Outcome.notPaired, .empty, .failed, .filesUnavailable] { XCTAssertFalse(outcome.dismissesItself) }
        XCTAssertEqual(ShareDestination.assistant.displayName(assistantName: "Robo"), "Robo")
        XCTAssertEqual(ShareDestination.project(id: "p", name: nil).displayName(), "Project")
    }

    func testEveryLinkSharedIsKeptNotOnlyTheFirst() {
        let share = ShareInbox.share(itemTitle: nil, url: "https://a.example", text: "look", contentText: nil, page: nil, moreURLs: ["https://b.example", "https://a.example", " https://c.example ", "https://b.example", ""])
        XCTAssertEqual(share.url, "https://a.example")
        XCTAssertEqual(share.text, "look\n\nhttps://b.example\nhttps://c.example", "the rest one to a line, each once")
        XCTAssertEqual(ShareInbox.share(itemTitle: nil, url: "https://a.example", text: nil, contentText: nil, page: nil, moreURLs: ["https://b.example"]).text, "https://b.example")
        XCTAssertEqual(ShareInbox.share(itemTitle: nil, url: "https://a.example", text: "see https://b.example", contentText: nil, page: nil, moreURLs: ["https://b.example"]).text, "see https://b.example", "a link the words hold is said once")
    }

    func testTiles() {
        XCTAssertEqual(ShareInbox.sizeToken(512), "512 B")
        XCTAssertEqual(ShareInbox.sizeToken(340 * 1024), "340 KB")
        XCTAssertEqual(ShareInbox.sizeToken(Int64(1.25 * 1024 * 1024)), "1.3 MB")
        XCTAssertEqual(ShareInbox.sizeToken(2 * 1024 * 1024), "2 MB")
        // A name and one fact: sentence case, no mid-dots, no capitals for kinds.
        let file = ShareInbox.fileTile(kind: .image, name: "IMG_2041.HEIC", size: 2_516_582)
        XCTAssertEqual(file, ShareInbox.Tile(kind: .image, name: "IMG_2041.HEIC", fact: "2.4 MB"))
        XCTAssertEqual(file.spoken, "Photo, IMG_2041.HEIC, 2.4 MB")
        XCTAssertEqual(ShareInbox.fileTile(kind: .pdf, name: "Quarterly-Report.pdf", size: 1_258_291).fact, "1.2 MB")
        XCTAssertEqual(ShareInbox.linkTile(url: "https://pill.dev", title: nil), ShareInbox.Tile(kind: .url, name: "pill.dev", fact: "Link"))
        XCTAssertEqual(ShareInbox.linkTile(url: "https://ridgeline.example/blue-hour", title: "  Blue hour  "), ShareInbox.Tile(kind: .url, name: "Blue hour", fact: "ridgeline.example"))
        XCTAssertEqual(ShareInbox.linkTile(url: "https://www.a.example/x", title: "   ").name, "a.example")
        XCTAssertEqual(ShareInbox.textTile("\n\n  First words  \nsecond"), ShareInbox.Tile(kind: .text, name: "First words", fact: "Text"))
        XCTAssertEqual(ShareInbox.firstLine(String(repeating: "a", count: 300)).count, 200)
        for tile in [file, ShareInbox.linkTile(url: "https://pill.dev", title: nil), ShareInbox.textTile("hi")] {
            XCTAssertFalse(tile.fact.contains("·") || tile.name.contains("·"))
            // A size (`2.4 MB`) is figures and a unit; a word fact (`Link`, `Text`) is never in capitals.
            if !tile.fact.contains(where: \.isNumber) { XCTAssertNotEqual(tile.fact, tile.fact.uppercased(), "no capitals for kinds: \(tile.fact)") }
        }
        XCTAssertEqual(ShareInbox.chipKind(mime: "image/heic"), .image)
        XCTAssertEqual(ShareInbox.chipKind(mime: "application/pdf"), .pdf)
        XCTAssertEqual(ShareInbox.chipKind(mime: "audio/m4a"), .audio)
        XCTAssertEqual(ShareInbox.chipKind(mime: "application/zip"), .file)
        XCTAssertEqual(ShareInbox.hostToken("https://www.example.com/a"), "example.com")
    }
}

final class ShareIconStoreTests: XCTestCase {
    private var container: URL!
    private var store: ShareIconStore!
    private let png = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3])

    override func setUpWithError() throws {
        container = FileManager.default.temporaryDirectory.appendingPathComponent("pill-icons-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: container, withIntermediateDirectories: true)
        store = ShareIconStore(container: container)
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: container)
    }

    private func at(_ digit: String) -> String { "sha256:" + String(repeating: digit, count: 64) }

    private func targets(_ pictures: String?...) -> ShareTargets {
        ShareTargets(assistantName: nil, projects: pictures.enumerated().map { .init(id: "prj_\($0)", name: "P\($0)", picture: $1) }, updatedAt: 0)
    }

    private var kept: [String] { ((try? FileManager.default.contentsOfDirectory(atPath: store.root.path)) ?? []).sorted() }

    func testKeepsWhatThePlacesNameAndForgetsTheRest() throws {
        store.sync([at("a"): png.base64EncodedString(), at("b"): png.base64EncodedString(), at("c"): png.base64EncodedString()], for: targets(at("a"), at("b"), nil))
        XCTAssertEqual(store.root.lastPathComponent, "pill-share-icons")
        XCTAssertEqual(kept, [String(repeating: "a", count: 64), String(repeating: "b", count: 64)], "one no project names is not kept")
        XCTAssertEqual(try Data(contentsOf: XCTUnwrap(store.url(for: at("a")))), png)
        // Named still, sent no more: kept. Named no more: gone.
        store.sync([:], for: targets(at("b")))
        XCTAssertEqual(kept, [String(repeating: "b", count: 64)])
        XCTAssertNil(store.url(for: at("a")))
        store.clear()
        XCTAssertFalse(FileManager.default.fileExists(atPath: store.root.path))
        store.clear()
    }

    func testOnlyASmallPictureUnderAHashIsKept() {
        for bad in ["sha256:" + String(repeating: "A", count: 64), "sha256:" + String(repeating: "a", count: 63), String(repeating: "a", count: 64), "sha256:../" + String(repeating: "a", count: 61), "sha256:" + String(repeating: "a", count: 64) + "\n", "sha512:" + String(repeating: "a", count: 64), ""] {
            XCTAssertNil(ShareIconStore.name(of: bad), bad)
            XCTAssertNil(store.url(for: bad))
            XCTAssertNil(ShareTargets.Project(id: "prj_1", name: "One", picture: bad).picture)
        }
        let most = png + Data(count: ShareIconStore.maxBytes - png.count)
        let words = Data("<svg xmlns='http://www.w3.org/2000/svg'/>".utf8)
        store.sync([at("a"): (most + Data([0])).base64EncodedString(), at("b"): most.base64EncodedString(), at("c"): words.base64EncodedString(), at("d"): "", at("e"): "not base64!"], for: targets(at("a"), at("b"), at("c"), at("d"), at("e")))
        XCTAssertEqual(kept, [String(repeating: "b", count: 64)])
        for head in [[0xFF, 0xD8, 0xFF, 0xE0], Array("GIF89a".utf8), Array("GIF87a".utf8), Array("RIFF1234WEBP".utf8)] as [[UInt8]] { XCTAssertTrue(ShareIconStore.isRaster(Data(head))) }
        for head in [[], [0x89], Array("RIFF1234WAVE".utf8), Array("GIF8".utf8)] as [[UInt8]] { XCTAssertFalse(ShareIconStore.isRaster(Data(head))) }
    }

    func testTargetsKeepAPicturesHashAndACapsulesName() throws {
        XCTAssertEqual(ShareTargets.capsules.count, 8)
        let targets = ShareTargets(assistantName: nil, projects: [.init(id: "prj_1", name: "One", picture: at("a")), .init(id: "prj_2", name: "Two", glyph: "capsule_moss"), .init(id: "prj_3", name: "Three", glyph: "capsule_rust")], updatedAt: 1)
        XCTAssertEqual(targets.projects.map(\.glyph), [nil, "capsule_moss", nil])
        let data = try JSONEncoder().encode(targets)
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        XCTAssertEqual(json["projects"] as? [[String: String]], [["id": "prj_1", "name": "One", "picture": at("a")], ["id": "prj_2", "name": "Two", "glyph": "capsule_moss"], ["id": "prj_3", "name": "Three"]])
        XCTAssertEqual(try JSONDecoder().decode(ShareTargets.self, from: data), targets)
        let odd = Data(#"{"projects":[{"id":"prj_1","name":"One","picture":7},{"id":"prj_2","name":"Two","picture":"x"}]}"#.utf8)
        XCTAssertEqual(try JSONDecoder().decode(ShareTargets.self, from: odd).projects.map(\.picture), [nil, nil])
    }
}
