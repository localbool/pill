import UIKit
import UserNotifications
import PillCore

/// The app's notification delegate: shows notifications while Pill is open, answers an ask from its Approve / Decline
/// actions, sends a reply typed on the assistant's In-app message, and hands a tapped notification's link to the web app.
///
/// A reply is queued on the device first (`QuickReplyQueue`, through the handle the extension recorded), then the page
/// is told (`QuickReplyRelay.typed`) and given a few seconds to hand it to the hub: taken, the notification goes (the
/// hub then marks the chat read on every device); refused, or no page in time (iOS launched Pill in the back without
/// one), it is replaced with one that says so and opens the chat, where the reply is sent once the app is open. A reply
/// on a notification from a hub that is no longer the paired one is never kept: the person is asked to open Pill, which
/// opens as it is rather than on that hub's chat.
///
/// The notification's `userInfo` is not trusted for an answer: only the handle the notification service extension
/// recorded (`QuickApprovePending`), used once, names the ask and its value. The answer goes into the quick-answer
/// queue first, so it is never lost; then it is offered to the background transport. v1.0 has none, so the
/// notification is replaced with one asking the person to open Pill, where the web app drains the queue and sends the
/// answer over its own hub connection. A notification with no known handle answers nothing.
final class QuickApproveHandler: NSObject, UNUserNotificationCenterDelegate {
    static let shared = QuickApproveHandler()

    private let queue = QuickAnswerQueue(store: AppGroupKeychain.shared)
    private let pending = QuickApprovePending(store: AppGroupKeychain.shared)
    private let replies = QuickReplyQueue(store: AppGroupKeychain.shared)
    private let replyPending = QuickReplyPending(store: AppGroupKeychain.shared)

    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        let content = notification.request.content
        // A dismiss arrives as empty content: nothing to show.
        if content.title.isEmpty && content.body.isEmpty {
            completionHandler([])
            return
        }
        // The fallback for a push that was not readable (or not from the paired hub) stays quiet here too.
        if content.interruptionLevel == .passive {
            completionHandler([.list])
            return
        }
        completionHandler([.banner, .list, .sound, .badge])
    }

    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        let request = response.notification.request
        let info = request.content.userInfo
        switch response.actionIdentifier {
        case PushPresentation.approveAction, PushPresentation.declineAction:
            let outcome = QuickApproveAnswer.answer(
                userInfo: info,
                approve: response.actionIdentifier == PushPresentation.approveAction,
                pending: pending,
                queue: queue
            )
            switch outcome {
            case .queued(let askId, let value):
                offer(askId: askId, value: value, identifier: request.identifier, center: center, done: completionHandler)
            case .open(let link):
                // The action runs in the background and cannot bring Pill forward; the link waits for the app.
                if let link { DispatchQueue.main.async { PillLinks.shared.open(link) } }
                completionHandler()
            }
        case PushPresentation.replyAction:
            let text = (response as? UNTextInputNotificationResponse)?.userText ?? ""
            let link = (info[PushPresentation.InfoKey.deepLink] as? String).flatMap { DeepLink.isNotificationLink($0) ? $0 : nil }
            let pairedHub = try? AppGroupKeychain.shared.string(for: PillKeys.pushHubId)
            switch QuickReplyAnswer.reply(userInfo: info, text: text, pairedHub: pairedHub, pending: replyPending, queue: replies) {
            case .queued(let entry):
                let followUp = QuickReplyAnswer.followUpUserInfo(replacing: info, link: link)
                handOff(entry, followUp: followUp, identifier: request.identifier, center: center, done: completionHandler)
            case .open(let chat):
                // Nothing was kept: the person writes it in the chat, never told it was sent. No chat for a reply whose
                // hub may no longer be the paired one: Pill opens as it is, never on a hub paired before.
                let followUp = QuickReplyAnswer.followUpUserInfo(replacing: info, link: chat)
                replace(identifier: request.identifier, title: NSLocalizedString("Open Pill to reply", comment: ""), userInfo: followUp, center: center, done: completionHandler)
            }
        case UNNotificationDefaultActionIdentifier:
            if let link = info[PushPresentation.InfoKey.deepLink] as? String, DeepLink.isNotificationLink(link) {
                DispatchQueue.main.async { PillLinks.shared.open(link) }
            }
            completionHandler()
        default:
            completionHandler()
        }
    }

    /// Tells the page a reply waits, and waits (`QuickReplyRelay.waitFor`) for how it ended. Registered before the page
    /// is told, so an answer that comes at once is never missed.
    private func handOff(_ entry: QuickReplyEntry, followUp: [String: String], identifier: String, center: UNUserNotificationCenter, done: @escaping () -> Void) {
        // The wait is kept within the time iOS gives a backgrounded app, asked for here and given back once it ends.
        let app = UIApplication.shared
        var task: UIBackgroundTaskIdentifier = .invalid
        task = app.beginBackgroundTask(withName: "dev.pill.app.quick-reply") {
            if task != .invalid { app.endBackgroundTask(task) }
            task = .invalid
        }
        let finish = {
            done()
            if task != .invalid { app.endBackgroundTask(task) }
            task = .invalid
        }
        // The handler lives for the app's life (`shared`): held strongly here.
        QuickReplyRelay.shared.wait(for: entry.clientMsgId) { result in
            switch result {
            case .sent:
                center.removeDeliveredNotifications(withIdentifiers: [identifier])
                finish()
            case .refused:
                self.replace(identifier: identifier, title: NSLocalizedString("Your reply wasn't sent", comment: ""), userInfo: followUp, center: center, done: finish)
            case .waiting:
                self.replace(identifier: identifier, title: NSLocalizedString("Open Pill to send your reply", comment: ""), userInfo: followUp, center: center, done: finish)
            }
        }
        NotificationCenter.default.post(name: QuickReplyRelay.typed, object: nil)
        // The page, if loaded, checks its line and catches up while it is up.
        NotificationCenter.default.post(name: BackgroundSync.wake, object: nil)
    }

    /// Puts a quiet notification in the place of the one under `identifier`, with `userInfo`
    /// (`QuickReplyAnswer.followUpUserInfo`): it opens the chat when tapped, and goes with the original's collapse id.
    private func replace(identifier: String, title: String, userInfo: [String: String], center: UNUserNotificationCenter, done: @escaping () -> Void) {
        let content = UNMutableNotificationContent()
        content.title = title
        content.userInfo = userInfo
        content.sound = nil
        let replacement = UNNotificationRequest(identifier: identifier, content: content, trigger: nil)
        center.removeDeliveredNotifications(withIdentifiers: [identifier])
        center.add(replacement) { _ in DispatchQueue.main.async(execute: done) }
    }

    /// Offers a queued answer to the transport; replaces the notification with "Open Pill to send your answer" when
    /// it was not sent (the answer is in the queue, so that is true).
    private func offer(askId: String, value: String, identifier: String, center: UNUserNotificationCenter, done: @escaping () -> Void) {
        Task {
            let sent = await (QuickApprove.transport?.send(askId: askId, value: value) ?? false)
            if sent {
                try? queue.remove(askId: askId)
                center.removeDeliveredNotifications(withIdentifiers: [identifier])
            } else {
                // Same identifier: the new notification takes the old one's place.
                let content = UNMutableNotificationContent()
                content.title = NSLocalizedString("Open Pill to send your answer", comment: "")
                content.userInfo = [PushPresentation.InfoKey.deepLink: "pill://inbox/\(askId)"]
                content.sound = nil
                let replacement = UNNotificationRequest(identifier: identifier, content: content, trigger: nil)
                center.removeDeliveredNotifications(withIdentifiers: [identifier])
                try? await center.add(replacement)
            }
            done()
        }
    }
}
