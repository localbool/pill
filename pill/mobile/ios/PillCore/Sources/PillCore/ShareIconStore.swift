// The projects' pictures the share sheet draws (`ShareTargets.Project.picture`), on disk and never in the Keychain:
// `<root>/pill-share-icons/<64 hex digits>`, the root the App Group container the app and the share extension both reach,
// each named by the hash of the picture it was made from. The web app sends each as a small PNG with the places
// (`syncShareTargets`); the app keeps those its places name and forgets the rest, and all of them on sign-out.

import Foundation

public final class ShareIconStore {
    public static let folderName = "pill-share-icons"
    /// The most bytes one picture may hold.
    public static let maxBytes = 64 * 1024
    /// The most pictures taken in one call: one for each project kept.
    public static let maxPerCall = ShareTargets.maxProjects

    /// `<container>/pill-share-icons`.
    public let root: URL

    public init(container: URL) {
        root = container.appendingPathComponent(Self.folderName, isDirectory: true)
    }

    #if os(iOS) || os(macOS)
    /// The App Group's store, or nil when the container is not there: letters show.
    public static func appGroup(_ group: String) -> ShareIconStore? {
        guard let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group) else { return nil }
        return ShareIconStore(container: container)
    }
    #endif

    /// Keeps the pictures given (base64, by `sha256:<64 hex>`) that `targets` name, and forgets every other one here. One
    /// that is not a small picture is left out; the rest are still kept.
    public func sync(_ pictures: [String: String], for targets: ShareTargets) {
        let named = Set(targets.projects.compactMap(\.picture))
        for (picture, base64) in pictures.filter({ named.contains($0.key) }).prefix(Self.maxPerCall) {
            guard let file = file(of: picture), let data = Self.decode(base64) else { continue }
            try? write(data, to: file)
        }
        let keep = Set(named.compactMap(Self.name(of:)))
        for name in (try? FileManager.default.contentsOfDirectory(atPath: root.path)) ?? [] where !keep.contains(name) {
            try? FileManager.default.removeItem(at: root.appendingPathComponent(name))
        }
    }

    /// Where a project's picture is, when it is here.
    public func url(for picture: String) -> URL? {
        guard let file = file(of: picture), FileManager.default.fileExists(atPath: file.path) else { return nil }
        return file
    }

    /// Signed out: every picture goes, and the folder.
    public func clear() {
        try? FileManager.default.removeItem(at: root)
    }

    private func file(of picture: String) -> URL? {
        Self.name(of: picture).map { root.appendingPathComponent($0, isDirectory: false) }
    }

    /// Whole or not at all: the share sheet may be reading it.
    private func write(_ data: Data, to file: URL) throws {
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        ShareFileStore.protect(root)
        #if os(iOS)
        try data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        #else
        try data.write(to: file, options: .atomic)
        #endif
        ShareFileStore.protect(file)
    }

    // MARK: - What a picture is

    /// A picture's file name: the 64 hex digits of `sha256:<64 hex>`, in lower case; nil for anything else.
    public static func name(of picture: String) -> String? {
        let prefix = "sha256:"
        guard picture.hasPrefix(prefix) else { return nil }
        let hex = picture.utf8.dropFirst(prefix.utf8.count)
        guard hex.count == 64, hex.allSatisfy({ (0x30...0x39).contains($0) || (0x61...0x66).contains($0) }) else { return nil }
        return String(picture.dropFirst(prefix.count))
    }

    /// The bytes of a picture as it was sent: base64 of 1 byte to `maxBytes`, a PNG, JPEG, GIF or WebP by its first bytes.
    static func decode(_ base64: String) -> Data? {
        // Too long is refused before it is decoded.
        guard base64.utf8.count <= (maxBytes + 2) / 3 * 4, let data = Data(base64Encoded: base64), (1...maxBytes).contains(data.count), isRaster(data) else { return nil }
        return data
    }

    /// Whether bytes begin as a PNG, a JPEG, a GIF or a WebP does.
    public static func isRaster(_ data: Data) -> Bool {
        let head = [UInt8](data.prefix(12))
        func has(_ bytes: [UInt8], at offset: Int = 0) -> Bool { head.dropFirst(offset).starts(with: bytes) }
        return has([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
            || has([0xFF, 0xD8, 0xFF])
            || has(Array("GIF87a".utf8)) || has(Array("GIF89a".utf8))
            || (has(Array("RIFF".utf8)) && has(Array("WEBP".utf8), at: 8))
    }
}
