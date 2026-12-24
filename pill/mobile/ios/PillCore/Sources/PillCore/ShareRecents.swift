// The projects last shared to on this phone, newest first (`share.recents`), and the rule that picks which places the
// share sheet's grid shows (waves/active #43189: at most three rows, then `All projects`).
//
// Native only: written by the share extension when a save to a project succeeds (never for the Assistant), read by the
// sheet, and deleted with `share.targets` on sign-out. The web app neither reads nor writes it.

import Foundation

public struct ShareRecents: Codable, Equatable {
    /// The most ids kept.
    public static let most = 8

    /// Project ids, newest first: safe ids only, each once, at most `most`.
    public private(set) var ids: [String]

    public init(ids: [String] = []) {
        var seen = Set<String>()
        self.ids = ids.filter { SafeId.isValid($0) && seen.insert($0).inserted }.prefix(Self.most).map { $0 }
    }

    private enum CodingKeys: String, CodingKey { case ids }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(ids: (try? c.decodeIfPresent([String].self, forKey: .ids)) ?? [])
    }

    /// With `id` first: an earlier mention moves to the front, the oldest falls off past `most`.
    public func recording(_ id: String) -> ShareRecents {
        guard SafeId.isValid(id) else { return self }
        return ShareRecents(ids: [id] + ids.filter { $0 != id })
    }

    /// The kept recents, or none when nothing was kept (or it cannot be read).
    public static func load(from store: SecureStore) -> ShareRecents {
        guard let data = try? store.data(for: PillKeys.shareRecents), !data.isEmpty,
              let recents = try? JSONDecoder().decode(ShareRecents.self, from: data) else { return ShareRecents() }
        return recents
    }

    /// Keeps a save to a project as the newest. The Assistant is never kept.
    public static func record(_ destination: ShareDestination, in store: SecureStore) throws {
        guard let id = destination.projectId else { return }
        try store.set(try JSONEncoder().encode(load(from: store).recording(id)), for: PillKeys.shareRecents)
    }

    public static func clear(from store: SecureStore) throws {
        try store.delete(PillKeys.shareRecents)
    }
}

/// Which places the share sheet's grid shows, and how the list's search matches a name. Kept free of UIKit so both are
/// tested on any platform; Android's `SharePayloadStore.gridPlaces` and `matches` follow the same rule.
public enum SharePlaces {
    /// The grid: the projects shown after the Assistant (in order), and whether `All projects` ends it. `hidden` when
    /// there is only the Assistant.
    public struct Grid: Equatable {
        public var projects: [ShareTargets.Project]
        public var showsAllProjects: Bool
        public var hidden: Bool { projects.isEmpty && !showsAllProjects }
    }

    /// Up to six places (four in one column) show as built. Past that: the Assistant, four projects (two in one column)
    /// and `All projects`. The projects are the one chosen from the list in this sheet, then the recents (newest
    /// first), then the app's order, each once, and only those still in `share.targets`.
    public static func grid(targets: ShareTargets, recents: [String], picked: String?, oneColumn: Bool) -> Grid {
        let all = targets.projects
        let fits = oneColumn ? 4 : 6
        if 1 + all.count <= fits { return Grid(projects: all, showsAllProjects: false) }
        let slots = oneColumn ? 2 : 4
        let byId = Dictionary(all.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        var seen = Set<String>()
        var shown: [ShareTargets.Project] = []
        for id in [picked].compactMap({ $0 }) + recents + all.map(\.id) where shown.count < slots {
            guard let project = byId[id], seen.insert(id).inserted else { continue }
            shown.append(project)
        }
        return Grid(projects: shown, showsAllProjects: true)
    }

    /// Whether a name holds what was typed, anywhere: case, accents and spaces at either end aside. Nothing typed
    /// matches every name.
    public static func matches(_ name: String, _ query: String) -> Bool {
        let q = fold(query.trimmingCharacters(in: .whitespacesAndNewlines))
        return q.isEmpty || fold(name).contains(q)
    }

    /// The projects a query keeps, in the app's order.
    public static func filter(_ projects: [ShareTargets.Project], _ query: String) -> [ShareTargets.Project] {
        projects.filter { matches($0.name, query) }
    }

    private static func fold(_ s: String) -> String {
        s.folding(options: [.caseInsensitive, .diacriticInsensitive, .widthInsensitive], locale: nil)
    }
}
