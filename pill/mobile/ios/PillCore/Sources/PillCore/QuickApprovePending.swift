// The asks a lock-screen action may answer. A notification's `userInfo` is not trusted: a push sent without
// `mutable-content` skips the notification service extension yet can still name the `PILL_ASK_APPROVAL` category and
// carry any ask id and value it likes. So only the extension, after opening a paired hub's envelope, records the ask
// and its two values here under a random 128-bit handle, and the notification carries only that handle. Choosing
// Approve or Decline looks the handle up and uses it once; a notification without a known handle answers nothing.

import Foundation

public struct PendingQuickApprove: Codable, Equatable {
    public let handle: String
    public let askId: String
    public let approveValue: String
    public let declineValue: String
    /// When the notification was opened, in ms since the epoch.
    public let createdAt: Int64
}

public final class QuickApprovePending {
    public static let maxEntries = 50
    /// Older entries are dropped: an ask left a week on the lock screen is answered in the app.
    public static let maxAge: TimeInterval = 7 * 24 * 60 * 60

    /// One lock for every instance in the process, as `QuickAnswerQueue`.
    static let lock = NSLock()

    private let store: SecureStore
    private let now: () -> Date

    public init(store: SecureStore, now: @escaping () -> Date = Date.init) {
        self.store = store
        self.now = now
    }

    /// Records an ask a notification may answer; returns the handle the notification carries.
    @discardableResult
    public func put(_ action: QuickApproveAction) throws -> String {
        let handle = Self.newHandle()
        let entry = PendingQuickApprove(
            handle: handle,
            askId: action.askId,
            approveValue: action.approveValue,
            declineValue: action.declineValue,
            createdAt: Self.ms(now())
        )
        Self.lock.lock()
        defer { Self.lock.unlock() }
        var entries = fresh(read())
        entries.append(entry)
        if entries.count > Self.maxEntries { entries.removeFirst(entries.count - Self.maxEntries) }
        try write(entries)
        return handle
    }

    /// The ask under a handle, removed so it answers once. Nil for a handle that is malformed, unknown, used or stale.
    public func take(handle: String) -> PendingQuickApprove? {
        guard Self.isHandle(handle) else { return nil }
        Self.lock.lock()
        defer { Self.lock.unlock() }
        let all = read()
        let kept = fresh(all)
        guard let found = kept.first(where: { $0.handle == handle }) else {
            if kept.count != all.count { try? write(kept) }
            return nil
        }
        try? write(kept.filter { $0.handle != handle })
        return found
    }

    /// Every entry still pending, oldest first (for tests and the eviction rule).
    public func all() -> [PendingQuickApprove] {
        Self.lock.lock()
        defer { Self.lock.unlock() }
        return fresh(read())
    }

    /// 32 lowercase hex characters.
    public static func isHandle(_ text: String) -> Bool {
        let bytes = Array(text.utf8)
        return bytes.count == 32 && bytes.allSatisfy { (0x30...0x39).contains($0) || (0x61...0x66).contains($0) }
    }

    static func newHandle() -> String {
        var rng = SystemRandomNumberGenerator()
        return PushCrypto.hex(Data((0..<16).map { _ in UInt8.random(in: 0...255, using: &rng) }))
    }

    private static func ms(_ date: Date) -> Int64 {
        Int64((date.timeIntervalSince1970 * 1000).rounded())
    }

    private func fresh(_ entries: [PendingQuickApprove]) -> [PendingQuickApprove] {
        let oldest = Self.ms(now()) - Int64(Self.maxAge * 1000)
        return entries.filter {
            $0.createdAt >= oldest && Self.isHandle($0.handle) && SafeId.isValid($0.askId)
                && !$0.approveValue.isEmpty && !$0.declineValue.isEmpty
        }
    }

    private func read() -> [PendingQuickApprove] {
        guard let data = try? store.data(for: PillKeys.quickApprovePending),
              let entries = try? JSONDecoder().decode([PendingQuickApprove].self, from: data) else { return [] }
        return entries
    }

    private func write(_ entries: [PendingQuickApprove]) throws {
        if entries.isEmpty {
            try store.delete(PillKeys.quickApprovePending)
        } else {
            try store.set(try JSONEncoder().encode(entries), for: PillKeys.quickApprovePending)
        }
    }
}

/// What choosing Approve or Decline on a notification does.
public enum QuickApproveOutcome: Equatable {
    /// The answer is in the queue: offer it to the transport, else ask the person to open Pill to send it.
    case queued(askId: String, value: String)
    /// Nothing was answered: take the person to this link in the app, if there is one. Never claims an answer.
    case open(String?)
}

public enum QuickApproveAnswer {
    /// Answers from a notification's `userInfo`: only through a handle the notification service extension recorded,
    /// used once. A forged notification (no handle, an unknown or used handle, an `ask_id` of its own) queues nothing.
    public static func answer(
        userInfo: [AnyHashable: Any],
        approve: Bool,
        pending: QuickApprovePending,
        queue: QuickAnswerQueue
    ) -> QuickApproveOutcome {
        let link = (userInfo[PushPresentation.InfoKey.deepLink] as? String).flatMap { DeepLink.isNotificationLink($0) ? $0 : nil }
        guard let handle = userInfo[PushPresentation.InfoKey.quickApproveHandle] as? String,
              let record = pending.take(handle: handle) else { return .open(link) }
        let value = approve ? record.approveValue : record.declineValue
        guard (try? queue.append(askId: record.askId, value: value)) != nil else {
            // Not kept: nothing may say the answer is waiting, so the app opens at the ask instead.
            return .open("pill://inbox/\(record.askId)")
        }
        return .queued(askId: record.askId, value: value)
    }
}
