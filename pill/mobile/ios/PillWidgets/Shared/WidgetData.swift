// Where the widgets' data lives and how a tap reaches the app (wiki `ux/widgets` §5 and §7). Compiled into the widget
// extension and the app: the app writes the snapshot (`widgetsSync`) and drains the link a widget's button left.
//
//   - the snapshot: the App Group's `pill-widgets/snapshot.json` (PillCore `WidgetSnapshotFile`)
//   - a button's link (`PillWidgetOpenIntent`): the App Group's defaults, `widget.pendingLink`, kept 60 s, and a
//     Darwin notification so an app already in front opens it at once
//   - Dictate (`PillWidgetDictateIntent`): a trusted native handoff, as a Shortcut's (`IntentHandoff` under
//     `share.intent` in the App Group Keychain, five minutes, taken once), and its `pill://intent/dictate` link left the
//     same way; never a bare link that starts the mic by itself
//   - Quick capture's Project: the system's Edit Widget sheet (`PillWidgetConfigIntent`), from the snapshot's projects

import AppIntents
import Foundation
import PillCore

enum WidgetStore {
    static var appGroup: String { AppGroupKeychain.accessGroup }

    static var url: URL? { WidgetSnapshotFile.url(appGroup: appGroup) }

    /// The snapshot the app wrote last, or the empty one (none yet, after sign-out, or unreadable): the quiet state.
    static func load() -> WidgetSnapshot {
        read() ?? .empty
    }

    /// Whether the app is paired, as its last snapshot says: false when it wrote none, cleared it (signed out), or it
    /// cannot be read yet. A widget's Dictate keeps a handoff only then (`PillWidgetDictateIntent`).
    static var paired: Bool {
        guard let url else { return false }
        return WidgetSnapshotFile.read(at: url)?.paired == true
    }

    /// The snapshot as read now: the empty one when the app has written none (or cleared it), nil when there is one
    /// that cannot be read yet (before the first unlock, the file is still protected) or no App Group at all.
    static func read() -> WidgetSnapshot? {
        guard let url else { return nil }
        if !FileManager.default.fileExists(atPath: url.path) { return .empty }
        // Not paired (signed out): drawn empty whatever else the file says.
        return WidgetSnapshotFile.read(at: url)?.shown
    }
}

/// The link a widget's button asked the app to open, held in the App Group until the app takes it.
enum WidgetPendingLink {
    static let key = "widget.pendingLink"
    static let atKey = "widget.pendingLinkAt"
    /// Older than this, a link is not opened: the app came to the front for something else.
    static let maxAge: TimeInterval = 60

    static var notificationName: String { WidgetStore.appGroup + ".widget.open" }

    private static var defaults: UserDefaults? { UserDefaults(suiteName: WidgetStore.appGroup) }

    /// Whether a widget may leave this link for the app: a widget link (`DeepLink.isWidgetLink`), or its Dictate
    /// handoff's exactly (`IntentHandoff.isDictateLink`); never an Ask's or the Inbox's Shortcut link, a pairing or a share.
    static func accepts(_ link: String) -> Bool {
        DeepLink.isWidgetLink(link) || IntentHandoff.isDictateLink(link)
    }

    /// Keeps a widget link (only one `accepts` takes) and tells a running app.
    static func store(_ link: String) {
        guard accepts(link), let d = defaults else { return }
        d.set(link, forKey: key)
        d.set(Date().timeIntervalSince1970, forKey: atKey)
        CFNotificationCenterPostNotification(CFNotificationCenterGetDarwinNotifyCenter(), CFNotificationName(notificationName as CFString), nil, nil, true)
    }

    /// The link waiting, taken once; nil when none, too old, or not a widget link.
    static func take() -> String? {
        guard let d = defaults, let link = d.string(forKey: key) else { return nil }
        let at = d.double(forKey: atKey)
        d.removeObject(forKey: key)
        d.removeObject(forKey: atKey)
        guard Date().timeIntervalSince1970 - at <= maxAge, accepts(link) else { return nil }
        return link
    }
}

/// A button on a widget (Quick capture's Type half): opens the app at a widget link. Compiled into the app too, so the
/// system can run it there; wherever it runs, the link goes through the App Group.
@available(iOS 17.0, *)
struct PillWidgetOpenIntent: AppIntent {
    static var title: LocalizedStringResource = "Open in Pill"
    static var openAppWhenRun: Bool = true
    static var isDiscoverable: Bool = false

    @Parameter(title: "Link")
    var link: String

    init() {}

    init(link: String) {
        self.link = link
    }

    func perform() async throws -> some IntentResult {
        WidgetPendingLink.store(link)
        return .result()
    }
}

/// Quick capture's Dictate (the Home Screen capsule's half, the Lock Screen's circle and row): keeps a Dictate handoff
/// natively, as the Dictate to Pill Shortcut does (`IntentHandoff` under `share.intent`, App Group Keychain), then
/// leaves its `pill://intent/dictate[?project=<id>]` link for the app. The web app starts the mic only for a link that
/// matches a handoff it takes (`getPendingIntent`), and never behind the App lock. With no project (or one whose id is
/// not safe) it names no destination: Home's new thread, as the capsule's Type half opens, never the Assistant's In-app
/// chat. Signed out (no paired snapshot), nothing is kept: the app opens on its pairing screen. Compiled into the app
/// too, as `PillWidgetOpenIntent` is.
@available(iOS 17.0, *)
struct PillWidgetDictateIntent: AppIntent {
    static var title: LocalizedStringResource = "Dictate in Pill"
    static var openAppWhenRun: Bool = true
    static var isDiscoverable: Bool = false

    @Parameter(title: "Project")
    var projectId: String?

    init() {}

    init(projectId: String?) {
        self.projectId = projectId
    }

    func perform() async throws -> some IntentResult {
        // Signed out: no handoff is left behind for whoever pairs next; the app opens as it is.
        guard WidgetStore.paired else { return .result() }
        let destination: ShareDestination? = projectId.flatMap { SafeId.isValid($0) ? .project(id: $0, name: nil) : nil }
        let handoff = IntentHandoff(action: .dictate, destination: destination, createdAt: IntentHandoff.nowMs())
        // Kept or not, the link still opens the composer; only a kept one may start the mic.
        try? handoff.save(to: AppGroupKeychain.shared)
        WidgetPendingLink.store(handoff.link)
        return .result()
    }
}

/// Quick capture's destination as the Edit Widget sheet lists it: the Assistant, then the open projects.
@available(iOS 17.0, *)
struct PillWidgetProjectEntity: AppEntity {
    static var typeDisplayRepresentation: TypeDisplayRepresentation = "Project"
    static var defaultQuery = PillWidgetProjectQuery()

    var id: String
    var name: String

    var displayRepresentation: DisplayRepresentation {
        DisplayRepresentation(title: "\(name)")
    }

    static func all(_ snapshot: WidgetSnapshot = WidgetStore.load()) -> [PillWidgetProjectEntity] {
        [PillWidgetProjectEntity(id: CaptureDestination.assistantId, name: Say.assistant(snapshot.capture.assistantName))]
            + snapshot.capture.projects.map { PillWidgetProjectEntity(id: $0.id, name: $0.name.isEmpty ? NSLocalizedString("Project", comment: "") : $0.name) }
    }
}

@available(iOS 17.0, *)
struct PillWidgetProjectQuery: EntityQuery {
    init() {}

    func entities(for identifiers: [String]) async throws -> [PillWidgetProjectEntity] {
        PillWidgetProjectEntity.all().filter { identifiers.contains($0.id) }
    }

    func suggestedEntities() async throws -> [PillWidgetProjectEntity] {
        PillWidgetProjectEntity.all()
    }

    /// When added: the most recently used project; the Assistant only when there is none.
    func defaultResult() async -> PillWidgetProjectEntity? {
        let s = WidgetStore.load()
        let all = PillWidgetProjectEntity.all(s)
        return all.first { $0.id == s.capture.defaultProjectId } ?? all.first
    }
}

@available(iOS 17.0, *)
struct PillWidgetConfigIntent: WidgetConfigurationIntent {
    static var title: LocalizedStringResource = "Quick capture"
    static var description = IntentDescription("Choose where a new thread starts.")

    @Parameter(title: "Project")
    var project: PillWidgetProjectEntity?

    init() {}

    init(project: PillWidgetProjectEntity?) {
        self.project = project
    }
}
