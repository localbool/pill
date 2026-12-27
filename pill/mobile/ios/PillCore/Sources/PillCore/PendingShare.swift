// What another app shared into Pill: the share extension saves it (`ShareInbox`), Pill offers `pill://share` the next
// time it comes to the front, and the web app takes it once (`getPendingShare`). Words and links ride in the Keychain;
// files never do: they are staged on disk (`ShareFileStore`) and only their metadata is kept here, read by the web a
// chunk at a time (`shareFileReadChunk`) and let go (`shareFileRelease`).

import Foundation

/// Where a share or an App Intent goes: the Assistant, or one synced open project.
/// JSON: `{"kind":"assistant"}` or `{"kind":"project","id":"<SafeId>","name":"…"}`.
public enum ShareDestination: Equatable, Codable {
    case assistant
    case project(id: String, name: String?)

    private enum CodingKeys: String, CodingKey { case kind, id, name }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        switch try c.decode(String.self, forKey: .kind) {
        case "assistant":
            self = .assistant
        case "project":
            let id = try c.decode(String.self, forKey: .id)
            guard SafeId.isValid(id) else {
                throw DecodingError.dataCorruptedError(forKey: .id, in: c, debugDescription: "not a safe id")
            }
            let name = (try? c.decodeIfPresent(String.self, forKey: .name)).flatMap(ShareTargets.cleanName)
            self = .project(id: id, name: name)
        default:
            throw DecodingError.dataCorruptedError(forKey: .kind, in: c, debugDescription: "unknown destination")
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .assistant:
            try c.encode("assistant", forKey: .kind)
        case .project(let id, let name):
            try c.encode("project", forKey: .kind)
            try c.encode(id, forKey: .id)
            try c.encodeIfPresent(name, forKey: .name)
        }
    }

    /// As the plugin hands it to the web.
    public var dictionary: [String: Any] {
        switch self {
        case .assistant:
            return ["kind": "assistant"]
        case .project(let id, let name):
            var out: [String: Any] = ["kind": "project", "id": id]
            if let name { out["name"] = name }
            return out
        }
    }

    /// The project's id, for a project.
    public var projectId: String? {
        if case .project(let id, _) = self { return id }
        return nil
    }

    /// What the person reads: the Assistant's name, or the project's (`Project` when it has none).
    public func displayName(assistantName: String = ShareTargets.defaultAssistantName) -> String {
        switch self {
        case .assistant: return Say.assistant(assistantName)
        case .project(_, let name): return name ?? NSLocalizedString("Project", comment: "")
        }
    }
}

/// One staged file's metadata, as `share.pending` keeps it: `{id, name, mime, size}`.
public struct SharedFile: Codable, Equatable {
    public var id: String
    public var name: String
    public var mime: String
    public var size: Int64

    public init(id: String, name: String, mime: String, size: Int64) {
        self.id = id
        self.name = name
        self.mime = mime
        self.size = size
    }

    /// Whether it is one `ShareFileStore` could have staged: a UUID id, a clean name, a size within the cap.
    var isWellFormed: Bool {
        ShareFileStore.isUUID(id) && !name.isEmpty && name == ShareFileStore.cleanName(name) && (0...ShareFileStore.maxFileBytes).contains(size)
            && !mime.isEmpty && mime.utf8.count <= 255
    }

    public var dictionary: [String: Any] {
        ["id": id, "name": name, "mime": mime, "size": Int(size)]
    }
}

public struct PendingShare: Codable, Equatable {
    public var title: String?
    public var text: String?
    public var url: String?
    public var destination: ShareDestination?
    /// The staged files' batch (`ShareFileStore`), present only with files.
    public var batchId: String?
    public var files: [SharedFile]?

    public init(title: String? = nil, text: String? = nil, url: String? = nil, destination: ShareDestination? = nil, batchId: String? = nil, files: [SharedFile]? = nil) {
        self.title = title?.isEmpty == true ? nil : title
        self.text = text?.isEmpty == true ? nil : text
        self.url = url?.isEmpty == true ? nil : url
        self.destination = destination
        let kept = (files ?? []).filter(\.isWellFormed).prefix(ShareFileStore.maxFiles)
        if let batchId, ShareFileStore.isUUID(batchId), !kept.isEmpty {
            self.batchId = batchId
            self.files = Array(kept)
        } else {
            self.batchId = nil
            self.files = nil
        }
    }

    private enum CodingKeys: String, CodingKey { case title, text, url, destination, batchId, files }

    /// Read leniently: a share saved before destinations and files (`{title, text, url}`) reads as it was, and a part
    /// that is malformed is dropped rather than losing the whole share.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        func string(_ key: CodingKeys) -> String? { try? c.decodeIfPresent(String.self, forKey: key) }
        self.init(
            title: string(.title),
            text: string(.text),
            url: string(.url),
            destination: try? c.decodeIfPresent(ShareDestination.self, forKey: .destination),
            batchId: string(.batchId),
            files: try? c.decodeIfPresent([SharedFile].self, forKey: .files)
        )
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(title, forKey: .title)
        try c.encodeIfPresent(text, forKey: .text)
        try c.encodeIfPresent(url, forKey: .url)
        try c.encodeIfPresent(destination, forKey: .destination)
        try c.encodeIfPresent(batchId, forKey: .batchId)
        try c.encodeIfPresent(files, forKey: .files)
    }

    public var isEmpty: Bool { title == nil && text == nil && url == nil && (files ?? []).isEmpty }

    /// The most of a shared title, text or link kept, in UTF-16 units (as Android caps it).
    public static let maxLength = 100_000

    /// Within the Keychain's comfort: a title or text cut to 100,000 units (never splitting a surrogate pair), a link
    /// longer than that dropped (a link cut short leads somewhere else). The destination and files are kept.
    public func capped() -> PendingShare {
        PendingShare(
            title: title.map { Self.prefix($0, Self.maxLength) },
            text: text.map { Self.prefix($0, Self.maxLength) },
            url: url.flatMap { $0.utf16.count <= Self.maxLength ? $0 : nil },
            destination: destination,
            batchId: batchId,
            files: files
        )
    }

    static func prefix(_ text: String, _ units: Int) -> String {
        guard text.utf16.count > units else { return text }
        var out = String.UnicodeScalarView()
        var used = 0
        for scalar in text.unicodeScalars {
            let width = scalar.utf16.count
            guard used + width <= units else { break }
            out.append(scalar)
            used += width
        }
        return String(out)
    }

    /// As the plugin hands it to the web: only the fields that are there.
    public var dictionary: [String: Any] {
        var out: [String: Any] = [:]
        if let title { out["title"] = title }
        if let text { out["text"] = text }
        if let url { out["url"] = url }
        if let destination { out["destination"] = destination.dictionary }
        if let batchId, let files, !files.isEmpty {
            out["batchId"] = batchId
            out["files"] = files.map(\.dictionary)
        }
        return out
    }

    public func save(to store: SecureStore) throws {
        try store.set(try JSONEncoder().encode(self), for: PillKeys.pendingShare)
    }

    /// The waiting share, read without taking it; nil when none is (or it cannot be read).
    public static func peek(in store: SecureStore) -> PendingShare? {
        guard let data = try? store.data(for: PillKeys.pendingShare), !data.isEmpty else { return nil }
        return try? JSONDecoder().decode(PendingShare.self, from: data)
    }

    /// The batch the waiting share names, for the sweep to keep (`ShareFileStore.sweep(keeping:)`): empty when none.
    public static func waitingBatch(in store: SecureStore) -> Set<String> {
        peek(in: store)?.batchId.map { [$0] } ?? []
    }

    /// Forgets the waiting share and lets its staged files go (signed out: nothing shared outlives the pairing).
    public static func discard(from store: SecureStore, files: ShareFileStore?) {
        let batch = peek(in: store)?.batchId
        try? store.delete(PillKeys.pendingShare)
        if let batch { try? files?.release(batchId: batch) }
    }

    /// Reads and deletes the pending share: it is handed over once. Its staged files stay on disk until the web lets
    /// them go (`ShareFileStore.release`) or the hour's sweep takes them.
    public static func take(from store: SecureStore) throws -> PendingShare? {
        guard let data = try store.data(for: PillKeys.pendingShare) else { return nil }
        try store.delete(PillKeys.pendingShare)
        guard let share = try? JSONDecoder().decode(PendingShare.self, from: data) else { return nil }
        return share.isEmpty ? nil : share
    }
}
