// Replies typed on the lock screen to the assistant's In-app message (`UNTextInputNotificationAction`), kept on the
// device until the hub has them.
//
// As with a lock-screen answer (`QuickApprovePending`), a notification's `userInfo` is not trusted: only the
// notification service extension, after opening a paired hub's envelope, records the In-app channel the reply is sent
// on under a random 128-bit handle, and the notification carries only that handle (and the paired hub's id). A reply
// looks the handle up and uses it once; a notification without a known handle sends nothing.
//
// Each handle and each queued reply is bound to the paired hub (`push.hub_id`) it was made under. A reply is sent only
// to that hub: one whose hub is not the paired hub now, or that names none (kept by an older build), is dropped, never
// sent. Unpairing, or pairing with another hub, lets go of both (`QuickReplyBinding`).
//
// A reply is queued (`qa.replies`) under an id of its own (`clientMsgId`, `qr` and 32 hex), chosen as it is typed. The
// web app reads the queue (`quickRepliesRead`), hands each to the hub as `channel.in_app_send` under the command id
// `qr_<clientMsgId>` (sent again, the hub keeps it once), and lets go of it (`quickRepliesDone`) only once the hub has
// it, or refused it for good. `QuickReplyRelay` tells the notification's handler which, so it can take the
// notification away or ask the person to open Pill.

import Foundation

public struct PendingQuickReply: Codable, Equatable {
    public let handle: String
    public let channel: String
    /// The paired hub whose push it came in; empty when stored without one, which is never used.
    public let hubId: String
    /// When the notification was opened, in ms since the epoch.
    public let createdAt: Int64

    enum CodingKeys: String, CodingKey {
        case handle, channel, hubId, createdAt
    }
}

extension PendingQuickReply {
    /// A handle stored without a hub reads as one with an empty hub, dropped as invalid (`QuickReplyPending.fresh`).
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        handle = try c.decode(String.self, forKey: .handle)
        channel = try c.decode(String.self, forKey: .channel)
        hubId = try c.decodeIfPresent(String.self, forKey: .hubId) ?? ""
        createdAt = try c.decode(Int64.self, forKey: .createdAt)
    }
}

/// The In-app channels a lock-screen reply may be sent on, by handle.
public final class QuickReplyPending {
    public static let maxEntries = 50
    /// Older entries are dropped: a message left a week on the lock screen is answered in the app.
    public static let maxAge: TimeInterval = 7 * 24 * 60 * 60

    static let lock = NSLock()

    private let store: SecureStore
    private let now: () -> Date

    public init(store: SecureStore, now: @escaping () -> Date = Date.init) {
        self.store = store
        self.now = now
    }

    /// Records the channel a notification's reply is sent on, for the paired hub whose push it came in; returns the
    /// handle the notification carries. Throws for a channel no reply may name, or no hub; and when the Keychain cannot
    /// be read, so the handles stored are never written over with this one alone.
    @discardableResult
    public func put(_ reply: QuickReplyAction, hubId: String) throws -> String {
        guard PushPayloadV1.isReplyChannel(reply.channel), PushCrypto.isContextId(hubId) else { throw SecureStoreError.badValue }
        let entry = PendingQuickReply(handle: QuickApprovePending.newHandle(), channel: reply.channel, hubId: hubId, createdAt: QuickReplyQueue.ms(now()))
        Self.lock.lock()
        defer { Self.lock.unlock() }
        var entries = fresh(try stored())
        entries.append(entry)
        if entries.count > Self.maxEntries { entries.removeFirst(entries.count - Self.maxEntries) }
        try write(entries)
        return entry.handle
    }

    /// The channel under a handle, removed so it is used once. Nil for a handle that is malformed, unknown, used or stale.
    public func take(handle: String) -> PendingQuickReply? {
        guard QuickApprovePending.isHandle(handle) else { return nil }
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

    public func all() -> [PendingQuickReply] {
        Self.lock.lock()
        defer { Self.lock.unlock() }
        return fresh(read())
    }

    /// Lets go of every handle.
    public func removeAll() throws {
        Self.lock.lock()
        defer { Self.lock.unlock() }
        try store.delete(PillKeys.quickReplyPending)
    }

    private func fresh(_ entries: [PendingQuickReply]) -> [PendingQuickReply] {
        let oldest = QuickReplyQueue.ms(now()) - Int64(Self.maxAge * 1000)
        return entries.filter {
            $0.createdAt >= oldest && QuickApprovePending.isHandle($0.handle) && PushPayloadV1.isReplyChannel($0.channel)
                && PushCrypto.isContextId($0.hubId)
        }
    }

    /// None when a Keychain read fails, as when nothing is stored.
    private func read() -> [PendingQuickReply] {
        (try? stored()) ?? []
    }

    /// What the Keychain holds: throws when it cannot be read. Stored handles that do not decode read as none (the next
    /// one recorded writes over them).
    private func stored() throws -> [PendingQuickReply] {
        guard let data = try store.data(for: PillKeys.quickReplyPending) else { return [] }
        return (try? JSONDecoder().decode([PendingQuickReply].self, from: data)) ?? []
    }

    private func write(_ entries: [PendingQuickReply]) throws {
        if entries.isEmpty {
            try store.delete(PillKeys.quickReplyPending)
        } else {
            try store.set(try JSONEncoder().encode(entries), for: PillKeys.quickReplyPending)
        }
    }
}

/// A reply typed on the lock screen, waiting for the hub.
public struct QuickReplyEntry: Codable, Equatable {
    public let clientMsgId: String
    public let channel: String
    public let text: String
    /// When it was typed, in ms since the epoch.
    public let at: Int64
    /// The paired hub it is sent to; empty when stored without one, which is never sent.
    public let hubId: String

    enum CodingKeys: String, CodingKey {
        case clientMsgId, channel, text, at, hubId
    }

    /// As the plugin hands it to the web.
    public var dictionary: [String: Any] {
        ["clientMsgId": clientMsgId, "channel": channel, "text": text, "at": at, "hubId": hubId]
    }
}

extension QuickReplyEntry {
    /// A reply stored without a hub reads as one with an empty hub, dropped as invalid (`QuickReplyQueue.fresh`).
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        clientMsgId = try c.decode(String.self, forKey: .clientMsgId)
        channel = try c.decode(String.self, forKey: .channel)
        text = try c.decode(String.self, forKey: .text)
        at = try c.decode(Int64.self, forKey: .at)
        hubId = try c.decodeIfPresent(String.self, forKey: .hubId) ?? ""
    }
}

/// The replies waiting for the hub (`qa.replies`), oldest first. Never more than 50: a reply past that is refused (the
/// person is asked to open Pill) rather than one waiting dropped.
public final class QuickReplyQueue {
    public static let maxEntries = 50
    /// The longest reply kept, in UTF-16 code units (`MAX_REPLY_TEXT` in `quickReply.ts`): a longer one is written in
    /// the app.
    public static let maxText = 4000
    /// A reply not sent in a week goes: whatever kept it from the hub will not change now.
    public static let maxAge: TimeInterval = 7 * 24 * 60 * 60

    static let lock = NSLock()

    private let store: SecureStore
    private let now: () -> Date

    public init(store: SecureStore, now: @escaping () -> Date = Date.init) {
        self.store = store
        self.now = now
    }

    /// Words worth sending: something besides white space, at most `maxText` units.
    public static func isText(_ text: String) -> Bool {
        !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && text.utf16.count <= maxText
    }

    /// `^[A-Za-z0-9_-]{8,64}$`, as the web reads one.
    public static func isClientMsgId(_ id: String) -> Bool {
        let bytes = Array(id.utf8)
        return (8...64).contains(bytes.count) && bytes.allSatisfy { SafeId.isAlnum($0) || $0 == 0x5f || $0 == 0x2d }
    }

    static func ms(_ date: Date) -> Int64 {
        Int64((date.timeIntervalSince1970 * 1000).rounded())
    }

    /// Every reply waiting, oldest first, whatever its hub.
    public func all() -> [QuickReplyEntry] {
        Self.lock.lock()
        defer { Self.lock.unlock() }
        return fresh(read())
    }

    /// The replies waiting for the paired hub, oldest first. Any for another hub is let go of: never sent. With no hub
    /// paired, none, and nothing is let go of: unpairing wipes them (`QuickReplyBinding.forget`). Throws when the
    /// Keychain cannot be read, which is not the same as none waiting: the page keeps its wait (`quickRepliesRead`
    /// refuses), and nothing is let go of.
    public func all(for pairedHub: String?) throws -> [QuickReplyEntry] {
        guard let pairedHub, !pairedHub.isEmpty else { return [] }
        Self.lock.lock()
        defer { Self.lock.unlock() }
        let all = try stored()
        let kept = fresh(all).filter { QuickReplyBinding.isPaired($0.hubId, pairedHub) }
        if kept.count != all.count { try? write(kept) }
        return kept
    }

    /// Queues a reply for a hub under a new id; throws for words not worth sending, a channel no reply may name, no
    /// hub, or a full queue; and when the Keychain cannot be read, so the replies waiting are never written over with
    /// this one alone.
    @discardableResult
    public func append(channel: String, text: String, hubId: String) throws -> QuickReplyEntry {
        guard PushPayloadV1.isReplyChannel(channel), Self.isText(text), PushCrypto.isContextId(hubId) else { throw SecureStoreError.badValue }
        let entry = QuickReplyEntry(clientMsgId: "qr" + QuickApprovePending.newHandle(), channel: channel, text: text, at: Self.ms(now()), hubId: hubId)
        Self.lock.lock()
        defer { Self.lock.unlock() }
        var entries = fresh(try stored())
        guard entries.count < Self.maxEntries else { throw SecureStoreError.badValue }
        entries.append(entry)
        try write(entries)
        return entry
    }

    /// Lets go of the replies the hub has (or refused for good).
    public func remove(_ ids: [String]) throws {
        let gone = Set(ids)
        Self.lock.lock()
        defer { Self.lock.unlock() }
        let all = read()
        let kept = fresh(all).filter { !gone.contains($0.clientMsgId) }
        if kept.count != all.count { try write(kept) }
    }

    /// Lets go of every reply.
    public func removeAll() throws {
        Self.lock.lock()
        defer { Self.lock.unlock() }
        try store.delete(PillKeys.quickReplies)
    }

    private func fresh(_ entries: [QuickReplyEntry]) -> [QuickReplyEntry] {
        let oldest = Self.ms(now()) - Int64(Self.maxAge * 1000)
        return entries.filter {
            $0.at >= oldest && Self.isClientMsgId($0.clientMsgId) && PushPayloadV1.isReplyChannel($0.channel) && Self.isText($0.text)
                && PushCrypto.isContextId($0.hubId)
        }
    }

    /// None when a Keychain read fails, as when nothing is stored.
    private func read() -> [QuickReplyEntry] {
        (try? stored()) ?? []
    }

    /// What the Keychain holds: throws when it cannot be read. Stored words that do not decode read as none (the next
    /// reply typed writes over them), never as a failure the page would wait on for good.
    private func stored() throws -> [QuickReplyEntry] {
        guard let data = try store.data(for: PillKeys.quickReplies) else { return [] }
        return (try? JSONDecoder().decode([QuickReplyEntry].self, from: data)) ?? []
    }

    private func write(_ entries: [QuickReplyEntry]) throws {
        if entries.isEmpty {
            try store.delete(PillKeys.quickReplies)
        } else {
            try store.set(try JSONEncoder().encode(entries), for: PillKeys.quickReplies)
        }
    }
}

/// What typing a reply on a notification does.
public enum QuickReplyOutcome: Equatable {
    /// Queued: offer it to the page, which hands it to the hub.
    case queued(QuickReplyEntry)
    /// Nothing was queued: take the person to this link in the app (the chat), if there is one; none for a reply whose
    /// hub may no longer be the paired one. Never claims a send.
    case open(String?)
}

public enum QuickReplyAnswer {
    /// Queues a reply from a notification's `userInfo`: only through a handle the notification service extension
    /// recorded, used once, and only while the hub it was recorded for is still the paired hub (`pairedHub`). A forged
    /// notification (no handle, an unknown or used one) queues nothing; nor does one from a hub no longer paired, nor
    /// words that are only white space, or too long for the lock screen (written in the app instead).
    ///
    /// Only a reply on the paired hub's notification keeps its link, since the chat is on the hub paired now: one
    /// refused by that hub's own rules (the words, a full queue), or whose handle is gone (a week old, or past the
    /// newest 50) from a notification the extension shows as the paired hub's (`pill_hub_id`, as Android's and the
    /// desktop's follow-ups read the hub). One whose hub is not paired, or that names none, opens Pill without it: its
    /// chat may be on a hub paired before.
    public static func reply(userInfo: [AnyHashable: Any], text: String, pairedHub: String?, pending: QuickReplyPending, queue: QuickReplyQueue) -> QuickReplyOutcome {
        let link = (userInfo[PushPresentation.InfoKey.deepLink] as? String).flatMap { DeepLink.isNotificationLink($0) ? $0 : nil }
        guard let handle = userInfo[PushPresentation.InfoKey.quickReplyHandle] as? String,
              let record = pending.take(handle: handle) else {
            let shownFor = (userInfo[PushPresentation.InfoKey.hubId] as? String) ?? ""
            return .open(QuickReplyBinding.isPaired(shownFor, pairedHub) ? link : nil)
        }
        guard QuickReplyBinding.isPaired(record.hubId, pairedHub) else { return .open(nil) }
        guard let entry = try? queue.append(channel: record.channel, text: text, hubId: record.hubId) else { return .open(link) }
        return .queued(entry)
    }

    /// The `userInfo` of the quiet notification put in the place of a reply's: the chat it opens (`link`), and the
    /// original's collapse id, so taking that back (`DeliveredNotifications.remove`, on a later send or the chat read)
    /// takes this one too.
    public static func followUpUserInfo(replacing original: [AnyHashable: Any], link: String?) -> [String: String] {
        var info: [String: String] = [:]
        if let link { info[PushPresentation.InfoKey.deepLink] = link }
        if let collapseId = original[PushPresentation.InfoKey.collapseId] as? String, !collapseId.isEmpty {
            info[PushPresentation.InfoKey.collapseId] = collapseId
        }
        return info
    }
}

/// The lock-screen replies' hub: each handle and reply names the paired hub it was made under, and none outlives that
/// pairing.
public enum QuickReplyBinding {
    /// Whether `hubId` is the paired hub: never when either is missing or empty.
    public static func isPaired(_ hubId: String, _ pairedHub: String?) -> Bool {
        guard let pairedHub, !pairedHub.isEmpty else { return false }
        return !hubId.isEmpty && hubId == pairedHub
    }

    /// Lets go of every reply handle (`qa.reply_pending`) and queued reply (`qa.replies`): on unpairing (`pushUnregister`),
    /// or pairing with another hub. Tries both before it throws.
    public static func forget(in store: SecureStore) throws {
        var failure: Error?
        do { try QuickReplyPending(store: store).removeAll() } catch { failure = error }
        do { try QuickReplyQueue(store: store).removeAll() } catch { failure = failure ?? error }
        if let failure { throw failure }
    }

    /// Called before `hubId` is stored as the paired hub (`pushRegister`): forgets the replies when it is not the hub
    /// stored now (or none is, or it cannot be read). Returns whether it did.
    @discardableResult
    public static func bind(hubId: String, in store: SecureStore) throws -> Bool {
        let previous = try? store.string(for: PillKeys.pushHubId)
        if let previous, previous == hubId { return false }
        try forget(in: store)
        return true
    }
}

/// How a queued reply ended, for the notification it was typed on.
public enum QuickReplyResult: Equatable {
    /// The hub has it.
    case sent
    /// The hub refused it for good.
    case refused
    /// No page took it in time: it waits on the device for the app.
    case waiting
}

/// Between the notification's handler (waiting on a reply) and the plugin (told by the page how each ended).
public final class QuickReplyRelay {
    public static let shared = QuickReplyRelay()
    /// Posted once a reply is queued: the plugin tells the page (`quickReply`), which reads the queue.
    public static let typed = Notification.Name("dev.pill.app.quickReplyTyped")
    /// How long a reply's notification waits on the page before it says to open Pill.
    public static let waitFor: TimeInterval = 8

    private let lock = NSLock()
    private var waiting: [String: (QuickReplyResult) -> Void] = [:]

    public init() {}

    /// Calls `done` once: with how the reply ended when the page says, else `.waiting` after `timeout`.
    public func wait(for clientMsgId: String, timeout: TimeInterval = QuickReplyRelay.waitFor, on queue: DispatchQueue = .main, _ done: @escaping (QuickReplyResult) -> Void) {
        lock.lock()
        waiting[clientMsgId] = { result in queue.async { done(result) } }
        lock.unlock()
        queue.asyncAfter(deadline: .now() + timeout) { [weak self] in self?.finish(clientMsgId, .waiting) }
    }

    /// The page let go of these replies: the hub has them (`sent`), or refused them (`refused`).
    public func settle(sent: [String], refused: [String]) {
        for id in sent { finish(id, .sent) }
        for id in refused { finish(id, .refused) }
    }

    /// Whether a reply is still waited on (for tests).
    public func isWaiting(_ clientMsgId: String) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return waiting[clientMsgId] != nil
    }

    private func finish(_ id: String, _ result: QuickReplyResult) {
        lock.lock()
        let done = waiting.removeValue(forKey: id)
        lock.unlock()
        done?(result)
    }
}
