// What a Shortcut, Siri or the Action Button asked of Pill (the app's App Intents: Ask, Dictate, Open Inbox), handed
// to the web app: the intent keeps it in the App Group Keychain under `share.intent` and opens
// `pill://intent/<action>[?project=<id>]`; the web app takes it once (`getPendingIntent`). The prompt never rides in
// the link. A handoff older than five minutes is dropped unread.

import Foundation

public enum IntentAction: String, Codable, CaseIterable {
    case ask
    case dictate
    case inbox
}

public struct IntentHandoff: Codable, Equatable {
    /// How long a handoff waits for the web app to take it, in ms.
    public static let ttlMs: Int64 = 5 * 60 * 1000
    /// The longest prompt kept, in UTF-16 units.
    public static let maxPrompt = 10_000

    public var action: IntentAction
    public var prompt: String?
    public var destination: ShareDestination?
    /// When the intent ran, in ms since the epoch.
    public var createdAt: Int64

    /// A prompt is kept only for Ask (trimmed, cut to `maxPrompt`); a destination only for Ask and Dictate.
    public init(action: IntentAction, prompt: String? = nil, destination: ShareDestination? = nil, createdAt: Int64) {
        self.action = action
        let words = prompt?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        self.prompt = action == .ask && !words.isEmpty ? PendingShare.prefix(words, Self.maxPrompt) : nil
        self.destination = action == .inbox ? nil : destination
        self.createdAt = createdAt
    }

    private enum CodingKeys: String, CodingKey { case action, prompt, destination, createdAt }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(
            action: try c.decode(IntentAction.self, forKey: .action),
            prompt: try? c.decodeIfPresent(String.self, forKey: .prompt),
            destination: try? c.decodeIfPresent(ShareDestination.self, forKey: .destination),
            createdAt: try c.decode(Int64.self, forKey: .createdAt)
        )
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(action, forKey: .action)
        try c.encodeIfPresent(prompt, forKey: .prompt)
        try c.encodeIfPresent(destination, forKey: .destination)
        try c.encode(createdAt, forKey: .createdAt)
    }

    public static func nowMs(_ date: Date = Date()) -> Int64 {
        Int64((date.timeIntervalSince1970 * 1000).rounded())
    }

    /// The link that tells the app: `pill://intent/<action>`, with `?project=<id>` for an Ask or Dictate to a project.
    /// Never the prompt.
    public var link: String {
        if action != .inbox, let id = destination?.projectId, SafeId.isValid(id) {
            return "pill://intent/\(action.rawValue)?project=\(id)"
        }
        return "pill://intent/\(action.rawValue)"
    }

    /// Whether `raw` is exactly a Dictate handoff's link, `pill://intent/dictate[?project=<id>]`, read as the web app's
    /// `parseDeepLink` reads it: scheme, kind and action in any ASCII case, a trailing slash aside, no fragment, and at
    /// most one `project`, a safe id, with nothing else. The one `pill://intent/…` link a widget may hand the app (its
    /// Dictate, `PillWidgetDictateIntent`); never an Ask's, the Inbox's, a pairing or a share.
    public static func isDictateLink(_ raw: String) -> Bool {
        let scalars = Array(raw.unicodeScalars)
        guard !scalars.isEmpty, raw.utf16.count <= DeepLink.maxLength, !scalars.contains(where: DeepLink.isSpaceOrControl) else { return false }
        let prefix = Array("pill://".unicodeScalars)
        guard scalars.count >= prefix.count else { return false }
        for (got, want) in zip(scalars, prefix) where DeepLink.asciiLower(String(got)) != String(want) { return false }
        let rest = scalars[prefix.count...]
        guard !rest.contains("#") else { return false }
        let path: ArraySlice<Unicode.Scalar>
        var query: ArraySlice<Unicode.Scalar> = []
        if let q = rest.firstIndex(of: "?") {
            path = rest[rest.startIndex..<q]
            query = rest[rest.index(after: q)...]
        } else {
            path = rest
        }
        var parts = path.split(separator: "/", omittingEmptySubsequences: false).map { String(String.UnicodeScalarView($0)) }
        if parts.count == 3, parts[2].isEmpty { parts.removeLast() }
        guard parts.count == 2, DeepLink.asciiLower(parts[0]) == "intent", DeepLink.asciiLower(parts[1]) == IntentAction.dictate.rawValue else { return false }
        var seen = 0
        for (key, value) in DeepLink.formParams(String(String.UnicodeScalarView(query))) {
            guard key == "project", SafeId.isValid(value) else { return false }
            seen += 1
        }
        return seen <= 1
    }

    /// As the plugin hands it to the web: `{action, prompt?, destination?}`.
    public var dictionary: [String: Any] {
        var out: [String: Any] = ["action": action.rawValue]
        if let prompt { out["prompt"] = prompt }
        if let destination { out["destination"] = destination.dictionary }
        return out
    }

    public func save(to store: SecureStore) throws {
        try store.set(try JSONEncoder().encode(self), for: PillKeys.shareIntent)
    }

    /// Reads and deletes the handoff: handed over once, and only within five minutes of the intent (one stamped more than
    /// a minute ahead of the clock counts as stale too). A read that fails still deletes it, so none is left to be taken
    /// later.
    public static func take(from store: SecureStore, now: Int64 = IntentHandoff.nowMs()) throws -> IntentHandoff? {
        let read: Data?
        do {
            read = try store.data(for: PillKeys.shareIntent)
        } catch {
            try? store.delete(PillKeys.shareIntent)
            throw error
        }
        guard let data = read else { return nil }
        try store.delete(PillKeys.shareIntent)
        guard let handoff = try? JSONDecoder().decode(IntentHandoff.self, from: data) else { return nil }
        let age = now - handoff.createdAt
        guard age >= -60_000, age <= ttlMs else { return nil }
        return handoff
    }
}
