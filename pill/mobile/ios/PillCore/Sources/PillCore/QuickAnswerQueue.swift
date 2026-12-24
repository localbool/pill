// Answers given from the lock screen, kept on the device until they reach the hub. The notification action appends
// one; the web app drains the queue (`quickAnswersTake`) when it starts or comes back, and sends each answer over its
// own hub connection. At most 50 entries, and a later answer to the same ask replaces the earlier one.

import Foundation

public struct QuickAnswer: Codable, Equatable {
    public let askId: String
    public let value: String
    /// When it was given, in ms since the epoch.
    public let at: Int64

    public init(askId: String, value: String, at: Int64) {
        self.askId = askId
        self.value = value
        self.at = at
    }

    /// As the plugin hands it to the web.
    public var dictionary: [String: Any] {
        ["askId": askId, "value": value, "at": at]
    }
}

public final class QuickAnswerQueue {
    public static let maxEntries = 50
    /// The longest answer value kept (the web drops longer ones too).
    static let maxValue = 1024

    private let store: SecureStore
    /// One lock for every queue in the process: each read-modify-write of `qa.queue` is whole, whichever instance does
    /// it. (The app and the extensions are separate processes; the Keychain item is the only thing they share.)
    static let lock = NSLock()

    public init(store: SecureStore) {
        self.store = store
    }

    /// Every queued answer, oldest first; entries that are not well formed are skipped.
    public func all() -> [QuickAnswer] {
        Self.lock.lock()
        defer { Self.lock.unlock() }
        return read()
    }

    /// Queues an answer, replacing any earlier one to the same ask and dropping the oldest past 50.
    @discardableResult
    public func append(askId: String, value: String, at date: Date = Date()) throws -> QuickAnswer {
        guard SafeId.isValid(askId), !value.isEmpty, value.utf16.count <= Self.maxValue else { throw SecureStoreError.badValue }
        let answer = QuickAnswer(askId: askId, value: value, at: Int64((date.timeIntervalSince1970 * 1000).rounded()))
        Self.lock.lock()
        defer { Self.lock.unlock() }
        var answers = read().filter { $0.askId != askId }
        answers.append(answer)
        if answers.count > Self.maxEntries { answers.removeFirst(answers.count - Self.maxEntries) }
        try write(answers)
        return answer
    }

    /// Drops the queued answer to one ask (sent another way).
    public func remove(askId: String) throws {
        Self.lock.lock()
        defer { Self.lock.unlock() }
        let answers = read()
        let kept = answers.filter { $0.askId != askId }
        if kept.count != answers.count { try write(kept) }
    }

    /// Every queued answer, emptying the queue.
    public func take() throws -> [QuickAnswer] {
        Self.lock.lock()
        defer { Self.lock.unlock() }
        let answers = read()
        try store.delete(PillKeys.quickAnswers)
        return answers
    }

    private func read() -> [QuickAnswer] {
        guard let data = try? store.data(for: PillKeys.quickAnswers),
              let answers = try? JSONDecoder().decode([QuickAnswer].self, from: data) else { return [] }
        return answers.filter { SafeId.isValid($0.askId) && !$0.value.isEmpty && $0.value.utf16.count <= Self.maxValue }
    }

    private func write(_ answers: [QuickAnswer]) throws {
        if answers.isEmpty {
            try store.delete(PillKeys.quickAnswers)
        } else {
            try store.set(try JSONEncoder().encode(answers), for: PillKeys.quickAnswers)
        }
    }
}
