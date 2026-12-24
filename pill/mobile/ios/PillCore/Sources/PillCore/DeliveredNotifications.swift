#if os(iOS)
import UserNotifications

/// Taking back delivered notifications, for a `dismiss` push: the notification service extension does it for an
/// alert push, the app's silent-push handler for a `content-available` one.
public enum DeliveredNotifications {
    /// Removes every delivered notification shown under this collapse id (the one stored in its `userInfo`, or its
    /// request identifier when APNs collapsed it under that id), then calls `done`.
    public static func remove(collapseId: String, center: UNUserNotificationCenter = .current(), done: @escaping () -> Void) {
        center.getDeliveredNotifications { delivered in
            let ids = delivered.compactMap { note -> String? in
                let request = note.request
                let stored = request.content.userInfo[PushPresentation.InfoKey.collapseId] as? String
                return stored == collapseId || request.identifier == collapseId ? request.identifier : nil
            }
            if !ids.isEmpty { center.removeDeliveredNotifications(withIdentifiers: ids) }
            done()
        }
    }
}
#endif
