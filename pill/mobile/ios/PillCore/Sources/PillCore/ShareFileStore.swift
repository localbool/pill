// Files another app shared into Pill, staged on disk (never in the Keychain, never whole in memory: a share extension
// has about 120 MB): `<root>/pill-share-inbox/<batchId>/<fileId>-<cleanName>`, the root the App Group container the
// app and the share extension both reach. The extension stages them as it reads the share, a 64 KiB piece at a time;
// the web app reads them back a chunk at a time (`readChunk`, by ids, never a path) and lets the batch go
// (`release`). Anything left behind is swept after an hour; the batch the waiting `share.pending` names is kept a
// day (Pill may be opened long after the share), and let go of as soon as a newer share or a sign-out replaces it.
//
// Caps, as Android's: at most 10 files, 50 MiB each and 100 MiB in all; a file over them is skipped and counted.

import Foundation

public enum ShareFileError: Error, Equatable {
    /// An id that is not a UUID, a length out of range, a negative offset.
    case badValue
    /// No such batch or file.
    case notFound
}

public final class ShareFileStore {
    public static let folderName = "pill-share-inbox"
    public static let maxFiles = 10
    public static let maxFileBytes: Int64 = 50 * 1024 * 1024
    public static let maxBatchBytes: Int64 = 100 * 1024 * 1024
    /// The piece a file is copied in.
    public static let copyChunk = 64 * 1024
    /// The most bytes one `readChunk` hands back (the web asks 512 KiB at a time).
    public static let maxReadChunk = 512 * 1024
    /// A batch left this long is swept.
    public static let staleAfter: TimeInterval = 60 * 60
    /// The batch a waiting share names (`sweep(keeping:)`) is swept only after this long.
    public static let keptStaleAfter: TimeInterval = 24 * 60 * 60
    /// The longest file name kept, in characters (its ending kept).
    public static let maxNameCharacters = 120
    /// The longest file name kept, in UTF-8 bytes: `<36-char id>-<name>` stays within a file system's 255 bytes even
    /// for names in CJK or emoji (3 or 4 bytes a character).
    public static let maxNameBytes = 180

    /// `<container>/pill-share-inbox`.
    public let root: URL

    public init(container: URL) {
        root = container.appendingPathComponent(Self.folderName, isDirectory: true)
    }

    #if os(iOS) || os(macOS)
    /// The App Group's store, or nil when the container is not there (a profile without the App Group): words and
    /// links still go, files cannot.
    public static func appGroup(_ group: String) -> ShareFileStore? {
        guard let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group) else { return nil }
        return ShareFileStore(container: container)
    }
    #endif

    // MARK: - Staging

    /// One batch being staged: files are added one by one as the share is read.
    public final class Batch {
        public let id: String
        public let dir: URL
        public private(set) var files: [SharedFile] = []
        /// Files left out: over a cap, or not read.
        public private(set) var skipped = 0
        private var total: Int64 = 0
        private let lock = NSLock()

        init(id: String, dir: URL) {
            self.id = id
            self.dir = dir
        }

        /// Copies a file in (a 64 KiB piece at a time), under the caps. Nil when it is skipped.
        @discardableResult
        public func add(from source: URL, name: String?, mime: String?) -> SharedFile? {
            lock.lock()
            defer { lock.unlock() }
            guard files.count < ShareFileStore.maxFiles else {
                skipped += 1
                return nil
            }
            let room = min(ShareFileStore.maxFileBytes, ShareFileStore.maxBatchBytes - total)
            if let size = ShareFileStore.fileSize(source), size > room {
                skipped += 1
                return nil
            }
            let fileId = UUID().uuidString.lowercased()
            let clean = ShareFileStore.cleanName(name ?? source.lastPathComponent)
            let target = dir.appendingPathComponent("\(fileId)-\(clean)", isDirectory: false)
            do {
                let written = try ShareFileStore.copy(from: source, to: target, limit: room)
                ShareFileStore.protect(target)
                let file = SharedFile(id: fileId, name: clean, mime: ShareFileStore.cleanMime(mime), size: written)
                files.append(file)
                total += written
                return file
            } catch {
                try? FileManager.default.removeItem(at: target)
                skipped += 1
                return nil
            }
        }

        /// A file that could not even be read counts as skipped.
        public func skip() {
            lock.lock()
            skipped += 1
            lock.unlock()
        }
    }

    /// A new batch's folder, after sweeping stale ones (`keeping`: the waiting share's batch, kept a day).
    public func newBatch(keeping: Set<String> = []) throws -> Batch {
        sweep(keeping: keeping)
        let id = UUID().uuidString.lowercased()
        let dir = root.appendingPathComponent(id, isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        Self.protect(root)
        Self.protect(dir)
        return Batch(id: id, dir: dir)
    }

    /// A file to stage: where it is now, and the name and MIME type it was shared with.
    public struct Source {
        public var url: URL
        public var name: String?
        public var mime: String?

        public init(_ url: URL, name: String? = nil, mime: String? = nil) {
            self.url = url
            self.name = name
            self.mime = mime
        }
    }

    /// Stages files in one go (what the share extension does one file at a time). Nil batch id when none was kept.
    public func stage(_ sources: [Source]) throws -> (batchId: String?, files: [SharedFile], skipped: Int) {
        let batch = try newBatch()
        for s in sources { batch.add(from: s.url, name: s.name, mime: s.mime) }
        if batch.files.isEmpty {
            try? FileManager.default.removeItem(at: batch.dir)
            return (nil, [], batch.skipped)
        }
        return (batch.id, batch.files, batch.skipped)
    }

    // MARK: - Reading back and letting go

    /// Up to `length` bytes of a staged file from `offset`, its whole size, and whether that reaches its end.
    public func readChunk(batchId: String, id: String, offset: Int64, length: Int) throws -> (data: Data, eof: Bool, size: Int64) {
        guard Self.isUUID(batchId), Self.isUUID(id), offset >= 0, (1...Self.maxReadChunk).contains(length) else { throw ShareFileError.badValue }
        guard let file = locate(batchId: batchId, id: id), let size = Self.fileSize(file) else { throw ShareFileError.notFound }
        guard offset < size else { return (Data(), true, size) }
        let handle: FileHandle
        do {
            handle = try FileHandle(forReadingFrom: file)
        } catch {
            throw ShareFileError.notFound
        }
        defer { try? handle.close() }
        try handle.seek(toOffset: UInt64(offset))
        let data = try handle.read(upToCount: length) ?? Data()
        return (data, offset + Int64(data.count) >= size, size)
    }

    /// Deletes a batch at once (nothing there is fine).
    public func release(batchId: String) throws {
        guard Self.isUUID(batchId) else { throw ShareFileError.badValue }
        let dir = root.appendingPathComponent(batchId, isDirectory: true)
        if FileManager.default.fileExists(atPath: dir.path) { try FileManager.default.removeItem(at: dir) }
    }

    /// Removes batches older than `staleAfter` (by their folder's modification date); one in `keeping` (the batch the
    /// waiting `share.pending` names) only once older than `keptStaleAfter`, so a share Pill takes hours later still
    /// has its files.
    public func sweep(now: Date = Date(), keeping: Set<String> = []) {
        let fm = FileManager.default
        guard let names = try? fm.contentsOfDirectory(atPath: root.path) else { return }
        let cutoff = now.addingTimeInterval(-Self.staleAfter)
        let keptCutoff = now.addingTimeInterval(-Self.keptStaleAfter)
        for name in names {
            let dir = root.appendingPathComponent(name, isDirectory: true)
            let modified = (try? fm.attributesOfItem(atPath: dir.path))?[.modificationDate] as? Date ?? .distantPast
            if modified < (keeping.contains(name) ? keptCutoff : cutoff) { try? fm.removeItem(at: dir) }
        }
    }

    /// The staged file `<id>-…` in the batch's folder, found by listing it: never a path the caller gave.
    func locate(batchId: String, id: String) -> URL? {
        let dir = root.appendingPathComponent(batchId, isDirectory: true)
        guard let names = try? FileManager.default.contentsOfDirectory(atPath: dir.path) else { return nil }
        guard let name = names.first(where: { $0.hasPrefix(id + "-") }) else { return nil }
        return dir.appendingPathComponent(name, isDirectory: false)
    }

    // MARK: - Helpers

    /// A lowercase UUID: `^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`.
    public static func isUUID(_ text: String) -> Bool {
        let bytes = Array(text.utf8)
        guard bytes.count == 36 else { return false }
        for (i, c) in bytes.enumerated() {
            if i == 8 || i == 13 || i == 18 || i == 23 {
                guard c == UInt8(ascii: "-") else { return false }
            } else {
                guard (0x30...0x39).contains(c) || (0x61...0x66).contains(c) else { return false }
            }
        }
        return true
    }

    /// A file's name as it is staged and shown: its last part only, no control or bidi characters, `_` for what
    /// Windows refuses, no leading dot, at most `maxNameCharacters` characters and `maxNameBytes` UTF-8 bytes with its
    /// ending kept; `file` when nothing is left.
    public static func cleanName(_ raw: String) -> String {
        let parts = raw.split(whereSeparator: { $0 == "/" || $0 == "\\" }).map(String.init)
        let last = parts.last(where: { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }) ?? ""
        var scalars = String.UnicodeScalarView()
        for scalar in last.unicodeScalars {
            let v = scalar.value
            if v < 0x20 || (0x7F...0x9F).contains(v) || v == 0x200E || v == 0x200F || (0x202A...0x202E).contains(v) || (0x2066...0x2069).contains(v) {
                continue
            }
            if "<>:\"|?*".unicodeScalars.contains(scalar) {
                scalars.append("_")
            } else {
                scalars.append(scalar)
            }
        }
        var out = String(scalars).trimmingCharacters(in: .whitespacesAndNewlines)
        while let first = out.first, first == "." || first.isWhitespace { out.removeFirst() }
        let dot = out.lastIndex(of: ".")
        let ext = dot.map { String(out[$0...]) }.flatMap { $0.count <= 16 && $0.count < out.count ? $0 : nil } ?? ""
        if out.count > maxNameCharacters {
            out = String(out.prefix(maxNameCharacters - ext.count)) + ext
        }
        // And within `maxNameBytes` of UTF-8, a whole character at a time from the end of its stem, its ending kept.
        if out.utf8.count > maxNameBytes {
            var stem = String(out.dropLast(ext.count))
            while !stem.isEmpty, stem.utf8.count + ext.utf8.count > maxNameBytes { stem.removeLast() }
            out = stem + ext
            if out.utf8.count > maxNameBytes { out = String(out.prefix(maxNameBytes / 4)) }
        }
        return out.isEmpty ? "file" : out
    }

    /// A MIME type as kept: `type/subtype` in plain ASCII, or `application/octet-stream`.
    public static func cleanMime(_ raw: String?) -> String {
        let fallback = "application/octet-stream"
        guard let raw = raw?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(), raw.utf8.count <= 255 else { return fallback }
        let parts = raw.split(separator: "/", omittingEmptySubsequences: false)
        let ok = parts.count == 2 && parts.allSatisfy { part in
            !part.isEmpty && part.utf8.allSatisfy { c in
                (0x30...0x39).contains(c) || (0x61...0x7a).contains(c) || "+-.".utf8.contains(c)
            }
        }
        return ok ? raw : fallback
    }

    static func fileSize(_ url: URL) -> Int64? {
        guard let attrs = try? FileManager.default.attributesOfItem(atPath: url.path) else { return nil }
        return (attrs[.size] as? NSNumber)?.int64Value
    }

    /// Copies `source` to `target` a 64 KiB piece at a time; throws (leaving the caller to remove `target`) once more
    /// than `limit` bytes come.
    static func copy(from source: URL, to target: URL, limit: Int64) throws -> Int64 {
        let input = try FileHandle(forReadingFrom: source)
        defer { try? input.close() }
        guard FileManager.default.createFile(atPath: target.path, contents: nil) else { throw CocoaError(.fileWriteUnknown) }
        let output = try FileHandle(forWritingTo: target)
        defer { try? output.close() }
        var written: Int64 = 0
        while true {
            let piece = try readPiece(input)
            guard let piece, !piece.isEmpty else { break }
            written += Int64(piece.count)
            guard written <= limit else { throw CocoaError(.fileWriteOutOfSpace) }
            try output.write(contentsOf: piece)
        }
        return written
    }

    /// One piece, its buffer let go at once on Apple platforms (a long copy never piles them up).
    private static func readPiece(_ input: FileHandle) throws -> Data? {
        #if canImport(ObjectiveC)
        return try autoreleasepool { try input.read(upToCount: copyChunk) }
        #else
        return try input.read(upToCount: copyChunk)
        #endif
    }

    /// Kept off backups, and readable only once the device has been unlocked since it started.
    static func protect(_ url: URL) {
        #if os(iOS)
        try? FileManager.default.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: url.path)
        #endif
        #if os(iOS) || os(macOS)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        var target = url
        try? target.setResourceValues(values)
        #endif
    }
}

