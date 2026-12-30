// Where a share or a Shortcut may go, as the web app last synced it (`syncShareTargets`): the Assistant and every open,
// non-archived project, in the order the app lists them. Kept in the App Group Keychain under `share.targets` so the
// share extension and the App Intents read it without the app running; deleted on sign-out.

import Foundation

public struct ShareTargets: Codable, Equatable {
    public struct Project: Codable, Equatable {
        public var id: String
        public var name: String
        /// The project's built-in glyph (one of `ShareTargets.glyphs`) or capsule (`ShareTargets.capsules`), or nil. An
        /// unknown name is dropped, never kept.
        public var glyph: String?
        /// Where the project's picture is kept (`sha256:<64 hex>`), or nil: its bytes are on disk (`ShareIconStore`), never
        /// here. A project with neither, or whose picture is not there, shows its first letter.
        public var picture: String?

        public init(id: String, name: String, glyph: String? = nil, picture: String? = nil) {
            self.id = id
            self.name = name
            self.glyph = glyph.flatMap { ShareTargets.glyphs.contains($0) || ShareTargets.capsules.contains($0) ? $0 : nil }
            self.picture = picture.flatMap { ShareIconStore.name(of: $0) == nil ? nil : $0 }
        }

        private enum CodingKeys: String, CodingKey { case id, name, glyph, picture }

        /// A project synced before glyphs or pictures were, or with a name this build cannot draw, still reads.
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.init(
                id: try c.decode(String.self, forKey: .id),
                name: try c.decode(String.self, forKey: .name),
                glyph: try? c.decodeIfPresent(String.self, forKey: .glyph),
                picture: try? c.decodeIfPresent(String.self, forKey: .picture)
            )
        }

        public func encode(to encoder: Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(id, forKey: .id)
            try c.encode(name, forKey: .name)
            try c.encodeIfPresent(glyph, forKey: .glyph)
            try c.encodeIfPresent(picture, forKey: .picture)
        }
    }

    /// The 22 project glyphs the app draws (`GLYPH_DRAWINGS`, client/app/src/ui.tsx), the only names kept.
    public static let glyphs: Set<String> = [
        "anchor", "arrows", "shield", "house", "folder", "server", "laptop", "page", "gear", "star", "heart",
        "bolt", "flag", "book", "box", "chart", "code", "bag", "leaf", "mountain", "briefcase", "calendar",
    ]

    /// The capsules a project's icon can be (`CAPSULES`, client/app/src/craft/capsules.ts), drawn in full colour.
    public static let capsules: Set<String> = [
        "capsule_moss", "capsule_porcelain", "capsule_cobalt", "capsule_butter", "capsule_ink", "capsule_lilac", "capsule_plum", "capsule_celadon",
    ]

    public static let defaultAssistantName = "Assistant"
    /// The most projects kept, and the longest name (in characters) kept of a project or the Assistant.
    public static let maxProjects = 200
    public static let maxName = 120

    public var assistantName: String
    public var projects: [Project]
    /// When the web app synced them, in ms since the epoch.
    public var updatedAt: Int64

    /// Checked as they come: ids that are not safe dropped (and repeats), names trimmed and cut, blank ones dropped,
    /// at most `maxProjects`.
    public init(assistantName: String?, projects: [Project], updatedAt: Int64) {
        self.assistantName = assistantName.flatMap(Self.cleanName) ?? Self.defaultAssistantName
        var seen = Set<String>()
        var kept: [Project] = []
        for p in projects where kept.count < Self.maxProjects {
            guard SafeId.isValid(p.id), !seen.contains(p.id), let name = Self.cleanName(p.name) else { continue }
            seen.insert(p.id)
            kept.append(Project(id: p.id, name: name, glyph: p.glyph, picture: p.picture))
        }
        self.projects = kept
        self.updatedAt = updatedAt
    }

    private enum CodingKeys: String, CodingKey { case assistantName, projects, updatedAt }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(
            assistantName: try? c.decodeIfPresent(String.self, forKey: .assistantName),
            projects: (try? c.decodeIfPresent([Project].self, forKey: .projects)) ?? [],
            updatedAt: (try? c.decodeIfPresent(Int64.self, forKey: .updatedAt)) ?? 0
        )
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(assistantName, forKey: .assistantName)
        try c.encode(projects, forKey: .projects)
        try c.encode(updatedAt, forKey: .updatedAt)
    }

    /// A name trimmed and cut to `maxName` characters; nil when nothing is left.
    public static func cleanName(_ raw: String) -> String? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        let cut = String(trimmed.prefix(maxName)).trimmingCharacters(in: .whitespacesAndNewlines)
        return cut.isEmpty ? nil : cut
    }

    /// Every destination, the Assistant first.
    public var destinations: [ShareDestination] {
        [.assistant] + projects.map { .project(id: $0.id, name: $0.name) }
    }

    /// A destination's glyph: the Assistant's is its own (drawn by the sheet), a project's as synced, else nil.
    public func glyph(of destination: ShareDestination) -> String? {
        guard let id = destination.projectId else { return nil }
        return projects.first { $0.id == id }?.glyph
    }

    public func save(to store: SecureStore) throws {
        try store.set(try JSONEncoder().encode(self), for: PillKeys.shareTargets)
    }

    /// The synced targets, or nil when none were synced (or they cannot be read).
    public static func load(from store: SecureStore) -> ShareTargets? {
        guard let data = try? store.data(for: PillKeys.shareTargets), !data.isEmpty else { return nil }
        return try? JSONDecoder().decode(ShareTargets.self, from: data)
    }

    public static func clear(from store: SecureStore) throws {
        try store.delete(PillKeys.shareTargets)
    }
}
