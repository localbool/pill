// What the Home Screen and Lock Screen widgets draw (Wave N7b, wiki `ux/widgets`): the web app builds it from the
// device's copy (`platform/widgetSnapshot.ts`) and hands it over as JSON (`widgetsSync`); the app writes it, sanitized,
// into the App Group, where the widget extension reads it. Read strictly, the same way on every device (the vectors'
// `snapshots`): never a secret, a token or a message body, only counts, titles and names, capped.
//
//   - `v` absent or 1; any other version, or text that is not one JSON object, is no snapshot at all
//   - counts: a JSON number, floored, kept within 0...1_000_000; anything else is 0
//   - strings trimmed; over 120 UTF-16 units, the first 119 and an ellipsis
//   - an entry whose id is not a safe id is dropped; an optional project id that is not one is left out
//   - a project icon only when it is one of the app's 22 glyph names
//   - times floored; not a number, or 0 and below, is 0; 2^63 - 1 and above is 2^63 - 1 (as Kotlin's Long)
//   - `redacted` (the App lock is on): titles and names come blank, and are valid so; the widgets draw bars
//   - at most 12 asks, 12 threads, 24 project lanes, 50 projects; the default project only when it is among them

import Foundation

public struct WidgetSnapshot: Equatable {
    public static let version = 1
    public static let maxBytes = 256 * 1024
    public static let maxCount = 1_000_000
    public static let maxText = 120
    public static let maxAsks = 12
    public static let maxThreads = 12
    public static let maxLanes = 24
    public static let maxProjects = 50
    /// The glyphs the app draws for a project (`GLYPH_DRAWINGS` in the web app's `ui.tsx`).
    public static let glyphNames: Set<String> = [
        "anchor", "arrows", "shield", "house", "folder", "server", "laptop", "page", "gear", "star", "heart",
        "bolt", "flag", "book", "box", "chart", "code", "bag", "leaf", "mountain", "briefcase", "calendar",
    ]

    public struct Ask: Equatable {
        public var id: String
        public var title: String
        public var projectId: String?
        public var projectName: String?
        public var projectIcon: String?
        public var roleName: String?
        public var raisedAt: Double
        public var blocking: Bool

        public init(id: String, title: String, projectId: String? = nil, projectName: String? = nil, projectIcon: String? = nil, roleName: String? = nil, raisedAt: Double, blocking: Bool) {
            self.id = id
            self.title = title
            self.projectId = projectId
            self.projectName = projectName
            self.projectIcon = projectIcon
            self.roleName = roleName
            self.raisedAt = raisedAt
            self.blocking = blocking
        }
    }

    public struct Inbox: Equatable {
        public var waitingCount = 0
        public var blockingCount = 0
        public var noticesCount = 0
        public var asks: [Ask] = []
        public init(waitingCount: Int = 0, blockingCount: Int = 0, noticesCount: Int = 0, asks: [Ask] = []) {
            self.waitingCount = waitingCount
            self.blockingCount = blockingCount
            self.noticesCount = noticesCount
            self.asks = asks
        }
    }

    /// One project's running threads; `projectId` "" is Home, outside any project.
    public struct Lane: Equatable {
        public var projectId: String
        public var projectName: String
        public var projectIcon: String?
        public var count: Int
        public init(projectId: String, projectName: String, projectIcon: String? = nil, count: Int) {
            self.projectId = projectId
            self.projectName = projectName
            self.projectIcon = projectIcon
            self.count = count
        }
    }

    public struct RunningThread: Equatable {
        public var id: String
        public var title: String
        public var projectId: String?
        public var projectName: String?
        public var projectIcon: String?
        public var roleName: String?
        public var startedAt: Double
        public var isDiscussion: Bool
        public init(id: String, title: String, projectId: String? = nil, projectName: String? = nil, projectIcon: String? = nil, roleName: String? = nil, startedAt: Double, isDiscussion: Bool) {
            self.id = id
            self.title = title
            self.projectId = projectId
            self.projectName = projectName
            self.projectIcon = projectIcon
            self.roleName = roleName
            self.startedAt = startedAt
            self.isDiscussion = isDiscussion
        }
    }

    public struct Running: Equatable {
        public var runningCount = 0
        public var queuedCount = 0
        public var byProject: [Lane] = []
        public var threads: [RunningThread] = []
        public init(runningCount: Int = 0, queuedCount: Int = 0, byProject: [Lane] = [], threads: [RunningThread] = []) {
            self.runningCount = runningCount
            self.queuedCount = queuedCount
            self.byProject = byProject
            self.threads = threads
        }
    }

    public struct Project: Equatable {
        public var id: String
        public var name: String
        public var icon: String?
        public init(id: String, name: String, icon: String? = nil) {
            self.id = id
            self.name = name
            self.icon = icon
        }
    }

    public struct Capture: Equatable {
        public var defaultProjectId: String?
        public var assistantName = "Assistant"
        public var projects: [Project] = []
        public init(defaultProjectId: String? = nil, assistantName: String = "Assistant", projects: [Project] = []) {
            self.defaultProjectId = defaultProjectId
            self.assistantName = assistantName
            self.projects = projects
        }
    }

    public var paired = false
    public var updatedAt: Double = 0
    /// The App lock is on: every title and name is blank and the widgets draw the locked bars instead.
    public var redacted = false
    public var inbox = Inbox()
    public var running = Running()
    public var capture = Capture()

    public init(paired: Bool = false, updatedAt: Double = 0, inbox: Inbox = Inbox(), running: Running = Running(), capture: Capture = Capture(), redacted: Bool = false) {
        self.paired = paired
        self.updatedAt = updatedAt
        self.redacted = redacted
        self.inbox = inbox
        self.running = running
        self.capture = capture
    }

    /// The empty snapshot: what a widget draws before the app has written one, or after sign-out (its quiet state).
    public static let empty = WidgetSnapshot()

    /// What a widget may draw from this snapshot: itself while the app is paired, else the empty one. A snapshot that
    /// says it is not paired (signed out, or written by an app mid sign-out) never shows a title, a name or a count.
    public var shown: WidgetSnapshot { paired ? self : .empty }

    // MARK: - Reading

    public static func decode(_ data: Data) -> WidgetSnapshot? {
        guard data.count <= maxBytes, let value = StrictJSON.parse(data) else { return nil }
        return decode(value)
    }

    public static func decode(_ text: String) -> WidgetSnapshot? {
        guard text.utf8.count <= maxBytes, let value = StrictJSON.parse(text) else { return nil }
        return decode(value)
    }

    static func decode(_ value: JSONValue) -> WidgetSnapshot? {
        guard case .object(let o) = value else { return nil }
        if let v = o["v"] {
            guard case .number(let n) = v, n == Double(version) else { return nil }
        }
        var s = WidgetSnapshot()
        if case .bool(true)? = o["paired"] { s.paired = true }
        s.updatedAt = time(o["updatedAt"])
        if case .bool(true)? = o["redacted"] { s.redacted = true }

        let inbox = object(o["inbox"])
        s.inbox.waitingCount = count(inbox["waitingCount"])
        s.inbox.blockingCount = count(inbox["blockingCount"])
        s.inbox.noticesCount = count(inbox["noticesCount"])
        s.inbox.asks = array(inbox["asks"]).compactMap { item -> Ask? in
            let a = object(item)
            guard let id = safeId(a["id"]) else { return nil }
            return Ask(
                id: id,
                title: text(a["title"]) ?? "",
                projectId: safeId(a["projectId"]),
                projectName: text(a["projectName"]),
                projectIcon: glyph(a["projectIcon"]),
                roleName: text(a["roleName"]),
                raisedAt: time(a["raisedAt"]),
                blocking: a["blocking"] == .bool(true)
            )
        }.prefix(maxAsks).map { $0 }

        let running = object(o["running"])
        s.running.runningCount = count(running["runningCount"])
        s.running.queuedCount = count(running["queuedCount"])
        s.running.byProject = array(running["byProject"]).compactMap { item -> Lane? in
            let l = object(item)
            guard case .string(let id)? = l["projectId"] else { return nil }
            guard id.isEmpty || SafeId.isValid(id) else { return nil }
            return Lane(projectId: id, projectName: text(l["projectName"]) ?? "", projectIcon: glyph(l["projectIcon"]), count: count(l["count"]))
        }.prefix(maxLanes).map { $0 }
        s.running.threads = array(running["threads"]).compactMap { item -> RunningThread? in
            let t = object(item)
            guard let id = safeId(t["id"]) else { return nil }
            return RunningThread(
                id: id,
                title: text(t["title"]) ?? "",
                projectId: safeId(t["projectId"]),
                projectName: text(t["projectName"]),
                projectIcon: glyph(t["projectIcon"]),
                roleName: text(t["roleName"]),
                startedAt: time(t["startedAt"]),
                isDiscussion: t["isDiscussion"] == .bool(true)
            )
        }.prefix(maxThreads).map { $0 }

        let capture = object(o["capture"])
        s.capture.projects = array(capture["projects"]).compactMap { item -> Project? in
            let p = object(item)
            guard let id = safeId(p["id"]) else { return nil }
            return Project(id: id, name: text(p["name"]) ?? "", icon: glyph(p["icon"]))
        }.prefix(maxProjects).map { $0 }
        if let name = text(capture["assistantName"]), !name.isEmpty { s.capture.assistantName = name }
        if let id = safeId(capture["defaultProjectId"]), s.capture.projects.contains(where: { $0.id == id }) {
            s.capture.defaultProjectId = id
        }
        return s
    }

    private static func object(_ v: JSONValue?) -> [String: JSONValue] {
        if case .object(let o)? = v { return o }
        return [:]
    }

    private static func array(_ v: JSONValue?) -> [JSONValue] {
        if case .array(let a)? = v { return a }
        return []
    }

    static func count(_ v: JSONValue?) -> Int {
        guard case .number(let n)? = v, !n.isNaN else { return 0 }
        let f = n.rounded(.down)
        if f <= 0 { return 0 }
        if f >= Double(maxCount) { return maxCount }
        return Int(f)
    }

    /// 2^63, the first double past Kotlin's `Long.MAX_VALUE`: a time at or past it is kept as that maximum.
    static let timeLimit = 9_223_372_036_854_775_808.0

    static func time(_ v: JSONValue?) -> Double {
        guard case .number(let n)? = v, !n.isNaN, n > 0 else { return 0 }
        return n >= timeLimit ? timeLimit : n.rounded(.down)
    }

    /// A kept time as whole milliseconds: never a trap, the maximum standing for anything at or past 2^63.
    public static func millis(_ t: Double) -> Int64 {
        guard !t.isNaN, t > 0 else { return 0 }
        return t >= timeLimit ? Int64.max : Int64(t.rounded(.down))
    }

    /// A string trimmed and capped; nil when it is not a string.
    static func text(_ v: JSONValue?) -> String? {
        guard case .string(let s)? = v else { return nil }
        return capped(jsTrim(s))
    }

    /// JavaScript's `String.prototype.trim`: its WhiteSpace and LineTerminator, nothing more.
    static func jsTrim(_ s: String) -> String {
        func space(_ u: Unicode.Scalar) -> Bool {
            switch u.value {
            case 0x09...0x0d, 0x20, 0xa0, 0x1680, 0x2000...0x200a, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff: return true
            default: return false
            }
        }
        let scalars = s.unicodeScalars
        guard let start = scalars.firstIndex(where: { !space($0) }), let end = scalars.lastIndex(where: { !space($0) }) else { return "" }
        return String(scalars[start...end])
    }

    /// The first 119 UTF-16 units and an ellipsis when longer than 120 (never half a surrogate pair).
    public static func capped(_ s: String) -> String {
        let units = Array(s.utf16)
        guard units.count > maxText else { return s }
        var head = Array(units.prefix(maxText - 1))
        if let last = head.last, UTF16.isLeadSurrogate(last) { head.removeLast() }
        return String(decoding: head, as: UTF16.self) + "\u{2026}"
    }

    private static func safeId(_ v: JSONValue?) -> String? {
        guard case .string(let s)? = v, SafeId.isValid(s) else { return nil }
        return s
    }

    private static func glyph(_ v: JSONValue?) -> String? {
        guard case .string(let s)? = v, glyphNames.contains(s) else { return nil }
        return s
    }

    // MARK: - Writing

    /// The sanitized form as JSON (sorted keys): what the app writes for the widgets, never the text it was handed.
    public func encoded() -> Data {
        func opt(_ d: inout [String: Any], _ key: String, _ value: String?) {
            if let value { d[key] = value }
        }
        let asks: [[String: Any]] = inbox.asks.map { a in
            var d: [String: Any] = ["id": a.id, "title": a.title, "raisedAt": Self.millis(a.raisedAt), "blocking": a.blocking]
            opt(&d, "projectId", a.projectId)
            opt(&d, "projectName", a.projectName)
            opt(&d, "projectIcon", a.projectIcon)
            opt(&d, "roleName", a.roleName)
            return d
        }
        let lanes: [[String: Any]] = running.byProject.map { l in
            var d: [String: Any] = ["projectId": l.projectId, "projectName": l.projectName, "count": l.count]
            opt(&d, "projectIcon", l.projectIcon)
            return d
        }
        let threads: [[String: Any]] = running.threads.map { t in
            var d: [String: Any] = ["id": t.id, "title": t.title, "startedAt": Self.millis(t.startedAt), "isDiscussion": t.isDiscussion]
            opt(&d, "projectId", t.projectId)
            opt(&d, "projectName", t.projectName)
            opt(&d, "projectIcon", t.projectIcon)
            opt(&d, "roleName", t.roleName)
            return d
        }
        let projects: [[String: Any]] = capture.projects.map { p in
            var d: [String: Any] = ["id": p.id, "name": p.name]
            opt(&d, "icon", p.icon)
            return d
        }
        let root: [String: Any] = [
            "v": Self.version,
            "paired": paired,
            "updatedAt": Self.millis(updatedAt),
            "redacted": redacted,
            "inbox": ["waitingCount": inbox.waitingCount, "blockingCount": inbox.blockingCount, "noticesCount": inbox.noticesCount, "asks": asks],
            "running": ["runningCount": running.runningCount, "queuedCount": running.queuedCount, "byProject": lanes, "threads": threads],
            "capture": ["defaultProjectId": capture.defaultProjectId.map { $0 as Any } ?? NSNull(), "assistantName": capture.assistantName, "projects": projects],
        ]
        return (try? JSONSerialization.data(withJSONObject: root, options: [.sortedKeys])) ?? Data("{}".utf8)
    }

    // MARK: - Asking it

    /// Where Quick capture goes: the widget's own choice (a project id, or `assistant`), else the most recently used
    /// project, else the Assistant. A chosen project no longer listed falls back as if nothing were chosen.
    public func captureDestination(chosen: String?) -> CaptureDestination {
        if chosen == CaptureDestination.assistantId { return .assistant(name: capture.assistantName) }
        if let chosen, let p = capture.projects.first(where: { $0.id == chosen }) { return .project(p) }
        if let id = capture.defaultProjectId, let p = capture.projects.first(where: { $0.id == id }) { return .project(p) }
        return .assistant(name: capture.assistantName)
    }

    public var isQuietInbox: Bool { inbox.waitingCount == 0 && inbox.asks.isEmpty }
    public var isQuietRunning: Bool { running.runningCount == 0 && running.threads.isEmpty }
}

/// Quick capture's destination: a project, or the Assistant.
public enum CaptureDestination: Equatable {
    public static let assistantId = "assistant"

    case project(WidgetSnapshot.Project)
    case assistant(name: String)

    public var name: String {
        switch self {
        case .project(let p): return p.name.isEmpty ? NSLocalizedString("Project", comment: "") : p.name
        case .assistant(let name): return Say.assistant(name)
        }
    }

    /// The app's word for what starts there: a project's thread is a discussion.
    public var label: String {
        switch self {
        case .project: return NSLocalizedString("New discussion", comment: "")
        case .assistant: return NSLocalizedString("New thread", comment: "")
        }
    }

    public var projectId: String? {
        if case .project(let p) = self { return p.id }
        return nil
    }
}

/// The App Group file the app writes and the widgets read: `pill-widgets/snapshot.json`.
public enum WidgetSnapshotFile {
    public static let folder = "pill-widgets"
    public static let name = "snapshot.json"

    public static func url(appGroup: String) -> URL? {
        #if os(iOS) || os(macOS)
        return FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroup)?
            .appendingPathComponent(folder, isDirectory: true)
            .appendingPathComponent(name, isDirectory: false)
        #else
        return nil
        #endif
    }

    /// The snapshot written, or nil (none yet, unreadable, or locked before the first unlock).
    public static func read(at url: URL) -> WidgetSnapshot? {
        guard let data = try? Data(contentsOf: url) else { return nil }
        return WidgetSnapshot.decode(data)
    }

    /// Writes the sanitized snapshot atomically, readable after the first unlock, kept out of backups.
    @discardableResult
    public static func write(_ snapshot: WidgetSnapshot, to url: URL) -> Bool {
        let dir = url.deletingLastPathComponent()
        do {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            #if os(iOS)
            try snapshot.encoded().write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            #else
            try snapshot.encoded().write(to: url, options: [.atomic])
            #endif
            #if os(iOS) || os(macOS)
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            var target = url
            try? target.setResourceValues(values)
            var folder = dir
            try? folder.setResourceValues(values)
            #endif
            return true
        } catch {
            return false
        }
    }

    @discardableResult
    public static func clear(at url: URL) -> Bool {
        do {
            try FileManager.default.removeItem(at: url)
            return true
        } catch {
            return !FileManager.default.fileExists(atPath: url.path)
        }
    }
}
