// Opens each push before iOS shows it. The relay sends
//
//   {"aps":{"mutable-content":1,"alert":{"title":"Pill","body":"New notification"},"sound":"default"},
//    "pill":{"v":1,"ct":"<envelope>","h":"<hub_id>"}}
//
// and this extension opens `pill.ct` with the device's push key from the App Group Keychain, but only when `pill.h`
// is the paired hub: pill.link does not bind a device token to a hub, so a push from any other hub is never decrypted.
// Anything that is not a readable push from the paired hub shows the minimal, silent fallback and nothing else,
// never the ciphertext and never a guess.
//
// Dismissals ("take back the notification for this ask") never come through here by design. The hub sends every
// `dismiss` envelope as a silent background push (`priority: "silent"`: `content-available`, no alert, no
// `mutable-content`), which iOS hands to the app (`AppDelegate.didReceiveRemoteNotification`, `PushInbox.silentDismiss`)
// and never to this extension. An extension cannot keep an alert push from showing: delivering empty content does not
// suppress it, and suppressing a notification needs Apple's restricted
// `com.apple.developer.usernotifications.filtering` entitlement, which Pill neither has nor relies on. So should a
// `dismiss` ever arrive as an alert push (an older hub, a misrouted send), this extension still takes back the earlier
// notifications, then shows the minimal fallback (silent, passive, revealing nothing) rather than empty content that
// would leave iOS to show the relay's placeholder alert with its sound.

import PillCore
import UserNotifications

final class NotificationService: UNNotificationServiceExtension {
    private var contentHandler: ((UNNotificationContent) -> Void)?
    private let lock = NSLock()

    override func didReceive(_ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void) {
        lock.lock()
        self.contentHandler = contentHandler
        lock.unlock()

        let store = AppGroupKeychain.shared
        let decision = PushInbox.decision(for: request.content.userInfo, store: store)
        switch decision {
        case .show(let shown):
            // The ask the actions answer is recorded here, under a handle; the notification carries only the handle.
            // So is the In-app channel a lock-screen reply is sent on, bound to the paired hub: with none, no reply.
            let pairedHub = try? store.string(for: PillKeys.pushHubId)
            let recorded = shown.recordingQuickApprove(in: QuickApprovePending(store: store))
                .recordingQuickReply(in: QuickReplyPending(store: store), pairedHub: pairedHub)
            deliver(Self.content(for: recorded))
        case .dismiss(let collapseId, let badge):
            dismiss(collapseId: collapseId, badge: badge)
        case .fallback:
            deliver(Self.fallback())
        }
    }

    override func serviceExtensionTimeWillExpire() {
        deliver(Self.fallback())
    }

    /// Hands content to iOS once; whichever of the work and the time limit comes first wins.
    private func deliver(_ content: UNNotificationContent) {
        lock.lock()
        let handler = contentHandler
        contentHandler = nil
        lock.unlock()
        handler?(content)
    }

    // MARK: - Content

    static func content(for shown: PushPresentation) -> UNNotificationContent {
        let content = UNMutableNotificationContent()
        content.title = shown.title
        content.body = shown.body
        content.threadIdentifier = shown.threadIdentifier
        if let badge = shown.badge { content.badge = NSNumber(value: badge) }
        content.sound = shown.playsSound ? .default : nil
        if let category = shown.categoryIdentifier { content.categoryIdentifier = category }
        content.userInfo = shown.userInfo
        if shown.passive { content.interruptionLevel = .passive }
        return content
    }

    /// The fallback: title only, silent and passive, no category, no thread, no badge change.
    static func fallback() -> UNNotificationContent {
        content(for: PushPresentation.fallback)
    }

    /// A `dismiss` that arrived as an alert push, which the hub never sends (see the top of this file): takes back what
    /// the earlier notification said (removes every delivered notification under the same collapse id), then delivers
    /// the minimal fallback with the badge it gives. Never empty content: that does not suppress the alert without the
    /// filtering entitlement, and iOS would show the relay's placeholder, with sound, instead.
    private func dismiss(collapseId: String?, badge: Int?) {
        let content = Self.content(for: PushPresentation.dismissArrivedAsAlert(badge: badge))
        guard let collapseId else {
            deliver(content)
            return
        }
        DeliveredNotifications.remove(collapseId: collapseId) { self.deliver(content) }
    }
}
