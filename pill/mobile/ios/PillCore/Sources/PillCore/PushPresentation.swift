// What a notification shows once its envelope opens, kept free of UserNotifications so it is tested on any platform.
// The notification service extension copies it onto `UNMutableNotificationContent`.

import Foundation

public struct PushPresentation: Equatable {
    /// What a notification shows when its envelope could not be opened or read: never the ciphertext, never a guess.
    public static var fallbackTitle: String { NSLocalizedString("New Pill notification", comment: "") }
    /// The category whose Approve / Decline actions answer an ask from the lock screen.
    public static let askCategory = "PILL_ASK_APPROVAL"
    public static let approveAction = "APPROVE"
    public static let declineAction = "DECLINE"
    /// The category whose text field replies to the assistant's In-app message from the lock screen, and its action.
    public static let inAppCategory = "PILL_IN_APP_ASSISTANT"
    public static let replyAction = "PILL_IN_APP_REPLY"

    /// Keys in the notification's `userInfo`, read back when someone taps it or picks an action.
    public enum InfoKey {
        public static let id = "id"
        public static let kind = "kind"
        public static let deepLink = "deep_link"
        public static let collapseId = "collapse_id"
        /// The handle of the ask a lock-screen action answers (`QuickApprovePending`); never the ask or its values.
        public static let quickApproveHandle = "pill_qa_handle"
        /// The handle of the In-app channel a lock-screen reply is sent on (`QuickReplyPending`); never the channel.
        public static let quickReplyHandle = "pill_qr_handle"
        /// The paired hub a reply's notification was shown for, beside its handle: a reply whose handle is gone keeps
        /// the chat only for the hub paired now (`QuickReplyAnswer.reply`).
        public static let hubId = "pill_hub_id"
    }

    public var title: String
    public var body: String
    public var threadIdentifier: String
    public var badge: Int?
    public var playsSound: Bool
    public var categoryIdentifier: String?
    public var userInfo: [String: String]
    /// Delivered quietly (`interruptionLevel = .passive`): no sound, no lighting the screen.
    public var passive: Bool = false
    /// The ask the actions answer, for the extension to record (`recordingQuickApprove`); never put in `userInfo`.
    public var quickApprove: QuickApproveAction?
    /// The channel a reply is sent on, for the extension to record (`recordingQuickReply`); never put in `userInfo`.
    public var quickReply: QuickReplyAction?

    /// The minimal notification for anything that is not a readable push from the paired hub: the fallback title, an
    /// empty body, silent and passive, no category (so no lock-screen answer), no thread and no badge change.
    public static let fallback = PushPresentation(
        title: fallbackTitle, body: "", threadIdentifier: "", badge: nil, playsSound: false, categoryIdentifier: nil,
        userInfo: [:], passive: true
    )

    /// What the notification service extension shows for a `dismiss` that arrived as an alert push. The hub sends
    /// dismissals as silent pushes only, which reach the app and never the extension; an extension cannot suppress an
    /// alert (empty content does not, and Pill has no filtering entitlement), so it shows the fallback, silent and
    /// passive, carrying the badge the dismissal gives.
    public static func dismissArrivedAsAlert(badge: Int?) -> PushPresentation {
        var shown = fallback
        shown.badge = badge
        return shown
    }

    public static func make(_ payload: PushPayloadV1) -> PushPresentation {
        var info: [String: String] = [InfoKey.id: payload.id, InfoKey.kind: payload.kind.rawValue]
        info[InfoKey.deepLink] = payload.deepLink
        info[InfoKey.collapseId] = payload.collapseId
        // Whitespace-only is no title (as on Android): the project's name, else "Pill".
        let title = [payload.title, payload.projectName].compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }.first { !$0.isEmpty } ?? "Pill"
        // The body is the hub's for this device: with private previews it is "New message", never the words.
        let category = payload.quickApprove != nil ? askCategory : payload.quickReply != nil ? inAppCategory : nil
        return PushPresentation(
            title: title,
            body: payload.body ?? "",
            threadIdentifier: payload.projectId ?? "",
            badge: payload.badge,
            // `subtle` plays the standard sound: iOS offers no softer one of its own.
            playsSound: payload.sound.plays,
            categoryIdentifier: category,
            userInfo: info,
            quickApprove: payload.quickApprove,
            quickReply: payload.quickReply
        )
    }

    /// Records the ask the actions answer and puts only its handle in `userInfo`. When it cannot be recorded the
    /// notification loses its actions rather than offering ones that would answer nothing.
    public func recordingQuickApprove(in pending: QuickApprovePending) -> PushPresentation {
        guard let action = quickApprove else { return self }
        var out = self
        out.quickApprove = nil
        if let handle = try? pending.put(action) {
            out.userInfo[InfoKey.quickApproveHandle] = handle
        } else {
            out.categoryIdentifier = nil
        }
        return out
    }

    /// Records the channel a reply is sent on, for the paired hub (`push.hub_id`, `pairedHub`), and puts only its handle
    /// and that hub (`pill_hub_id`) in `userInfo`. When it cannot be recorded, or no hub is paired, the notification
    /// loses its reply field rather than offering one that would send nothing.
    public func recordingQuickReply(in pending: QuickReplyPending, pairedHub: String?) -> PushPresentation {
        guard let reply = quickReply else { return self }
        var out = self
        out.quickReply = nil
        if let pairedHub, let handle = try? pending.put(reply, hubId: pairedHub) {
            out.userInfo[InfoKey.quickReplyHandle] = handle
            out.userInfo[InfoKey.hubId] = pairedHub
        } else if out.categoryIdentifier == PushPresentation.inAppCategory {
            out.categoryIdentifier = nil
        }
        return out
    }

    /// What to do with an arriving push, decided before anything is decrypted. pill.link does not bind a device token
    /// to a hub, so any hub could send to this device: an envelope whose hub (`pill.h`) is missing or is not the paired
    /// hub is never opened. `open` decrypts and reads the envelope, and runs only for the paired hub.
    public static func decide(h: String?, pairedHub: String?, open: () -> PushPayloadV1?) -> PushDecision {
        guard let h, let pairedHub, !pairedHub.isEmpty, h == pairedHub else { return .fallback }
        guard let payload = open() else { return .fallback }
        if payload.kind == .dismiss { return .dismiss(collapseId: payload.collapseId, badge: payload.badge) }
        return .show(make(payload))
    }
}

public enum PushDecision: Equatable {
    /// Show this notification.
    case show(PushPresentation)
    /// Take back the delivered notifications under this collapse id, and show nothing. Arrives as a silent push (the
    /// app's `didReceiveRemoteNotification`); in the notification service extension it can only fall back to
    /// `PushPresentation.dismissArrivedAsAlert`.
    case dismiss(collapseId: String?, badge: Int?)
    /// Show `PushPresentation.fallback` and reveal nothing else.
    case fallback
}

/// Reading a push as it arrives (`userInfo` from APNs), shared by the notification service extension and the app's
/// silent-push handler:
///
///   {"aps":{...},"pill":{"v":1,"ct":"<envelope>","h":"<hub_id>"}}
public enum PushInbox {
    /// What to do with a push: the paired-hub check comes first, and only then is the envelope opened.
    public static func decision(for userInfo: [AnyHashable: Any], store: SecureStore) -> PushDecision {
        let pill = userInfo["pill"] as? [String: Any]
        let paired = try? store.string(for: PillKeys.pushHubId)
        return PushPresentation.decide(h: pill?["h"] as? String, pairedHub: paired) { open(pill, store: store) }
    }

    /// Opens `pill.ct` with the push key, for the paired hub (the caller has checked `pill.h`). The envelope binds the
    /// hub and device ids into its key, so it opens only if it was sealed for exactly this pairing.
    static func open(_ pill: [String: Any]?, store: SecureStore) -> PushPayloadV1? {
        guard let ct = pill?["ct"] as? String,
              let sk = try? store.data(for: PillKeys.pushSk),
              let hubId = try? store.string(for: PillKeys.pushHubId),
              let deviceId = try? store.string(for: PillKeys.pushDeviceId),
              let json = try? PushCrypto.open(deviceSk: sk, hubId: hubId, deviceId: deviceId, ct: ct) else { return nil }
        return PushPayloadV1.parse(json)
    }

    /// Whether a push names the paired hub (`pill.h`): any hub could send to this device, so only its own wakes the page
    /// to catch up. False with no hub paired. Nothing is opened to say so.
    public static func isFromPairedHub(_ userInfo: [AnyHashable: Any], store: SecureStore) -> Bool {
        guard let h = (userInfo["pill"] as? [String: Any])?["h"] as? String,
              let paired = try? store.string(for: PillKeys.pushHubId), !paired.isEmpty else { return false }
        return h == paired
    }

    /// A silent push (`content-available`) shows nothing: the only thing it may do is take back earlier notifications.
    /// Nil means do nothing.
    public static func silentDismiss(for userInfo: [AnyHashable: Any], store: SecureStore) -> (collapseId: String?, badge: Int?)? {
        if case .dismiss(let collapseId, let badge) = decision(for: userInfo, store: store) { return (collapseId, badge) }
        return nil
    }
}
