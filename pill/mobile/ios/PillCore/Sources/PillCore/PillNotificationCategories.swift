#if os(iOS)
import Foundation
import UserNotifications

/// The notification categories Pill registers: an ask answered from the lock screen, and the assistant's In-app message
/// replied to from it. Every action needs the device unlocked first, so nobody holding a locked phone can answer or
/// reply for its owner.
///
/// Categories are static, registered once by the app, so the action titles are the generic "Approve" / "Decline"
/// rather than a payload's own `approve_label` / `decline_label`; the values sent are still the payload's.
public enum PillNotificationCategories {
    public static func register(on center: UNUserNotificationCenter = .current()) {
        let approve = UNNotificationAction(
            identifier: PushPresentation.approveAction,
            title: NSLocalizedString("Approve", comment: "Answers an Ask from its notification"),
            options: [.authenticationRequired]
        )
        let decline = UNNotificationAction(
            identifier: PushPresentation.declineAction,
            title: NSLocalizedString("Decline", comment: "Answers an Ask from its notification"),
            options: [.authenticationRequired, .destructive]
        )
        let ask = UNNotificationCategory(
            identifier: PushPresentation.askCategory,
            actions: [approve, decline],
            intentIdentifiers: [],
            options: []
        )
        // A reply to the assistant's In-app message, typed on the lock screen once the device is unlocked. Static like
        // the ask's: the placeholder is the generic "Message", whatever the payload's own.
        let reply = UNTextInputNotificationAction(
            identifier: PushPresentation.replyAction,
            title: NSLocalizedString("Reply", comment: "Replies to a message from its notification"),
            options: [.authenticationRequired],
            textInputButtonTitle: NSLocalizedString("Send", comment: ""),
            textInputPlaceholder: NSLocalizedString("Message", comment: "In an empty reply field")
        )
        let inApp = UNNotificationCategory(
            identifier: PushPresentation.inAppCategory,
            actions: [reply],
            intentIdentifiers: [],
            options: []
        )
        center.setNotificationCategories([ask, inApp])
    }
}
#endif
