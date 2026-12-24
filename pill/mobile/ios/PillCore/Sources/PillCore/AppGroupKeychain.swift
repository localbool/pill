// Where the app and its extensions keep secrets they share: generic-password Keychain items in the App Group's access
// group, readable after the first unlock (a push arrives with the phone locked) and never backed up or synced to
// another device. `SecureStore` is the seam the queue and tests use; on Linux only the in-memory store exists.

import Foundation
#if canImport(Security)
import Security
#endif

/// The keys the native side owns. The web may not read or write any of them (`push.*`, `qa.*`, `share.*`).
public enum PillKeys {
    /// The raw 32-byte X25519 push private key.
    public static let pushSk = "push.sk"
    public static let pushHubId = "push.hub_id"
    public static let pushDeviceId = "push.device_id"
    /// JSON array of `{askId, value, at}`, at most 50.
    public static let quickAnswers = "qa.queue"
    /// JSON array of the asks a notification may answer, under random handles (`QuickApprovePending`), at most 50.
    public static let quickApprovePending = "qa.pending"
    /// JSON array of the In-app channels a lock-screen reply may be sent on, under random handles, each with the paired
    /// hub it came from (`QuickReplyPending`).
    public static let quickReplyPending = "qa.reply_pending"
    /// JSON array of `{clientMsgId, channel, text, at, hubId}`: replies typed on the lock screen, until the hub has them.
    public static let quickReplies = "qa.replies"
    /// JSON `{title?, text?, url?, destination?, batchId?, files?}` from the share extension (`PendingShare`).
    public static let pendingShare = "share.pending"
    /// JSON `{assistantName, projects: [{id, name}], updatedAt}`: where a share or a Shortcut may go (`ShareTargets`).
    public static let shareTargets = "share.targets"
    /// JSON `{action, prompt?, destination?, createdAt}` from an App Intent, for 5 minutes (`IntentHandoff`).
    public static let shareIntent = "share.intent"
    /// JSON `{ids}`: up to 8 project ids shared to on this phone, newest first (`ShareRecents`). Native only.
    public static let shareRecents = "share.recents"

    static let nativePrefixes = ["push.", "qa.", "share."]

    /// A vault key: `^[a-z0-9._-]{1,64}$`.
    public static func isValid(_ key: String) -> Bool {
        let bytes = Array(key.utf8)
        return (1...64).contains(bytes.count) && bytes.allSatisfy {
            (0x61...0x7a).contains($0) || (0x30...0x39).contains($0) || $0 == 0x2e || $0 == 0x5f || $0 == 0x2d
        }
    }

    /// Whether the web may use this key: a valid vault key outside the native-only prefixes.
    public static func isWebKey(_ key: String) -> Bool {
        isValid(key) && !nativePrefixes.contains { key.hasPrefix($0) }
    }
}

public enum SecureStoreError: Error, Equatable {
    case badKey
    case badValue
    case status(Int32)
}

public protocol SecureStore: AnyObject {
    func data(for key: String) throws -> Data?
    func set(_ data: Data, for key: String) throws
    func delete(_ key: String) throws
}

extension SecureStore {
    public func string(for key: String) throws -> String? {
        guard let data = try data(for: key) else { return nil }
        return String(data: data, encoding: .utf8)
    }

    public func set(_ string: String, for key: String) throws {
        try set(Data(string.utf8), for: key)
    }
}

/// A store in memory, for tests and for places with no Keychain.
public final class MemoryStore: SecureStore {
    private var items: [String: Data] = [:]
    private let lock = NSLock()

    public init() {}

    public func data(for key: String) throws -> Data? {
        guard PillKeys.isValid(key) else { throw SecureStoreError.badKey }
        lock.lock()
        defer { lock.unlock() }
        return items[key]
    }

    public func set(_ data: Data, for key: String) throws {
        guard PillKeys.isValid(key) else { throw SecureStoreError.badKey }
        lock.lock()
        defer { lock.unlock() }
        items[key] = data
    }

    public func delete(_ key: String) throws {
        guard PillKeys.isValid(key) else { throw SecureStoreError.badKey }
        lock.lock()
        defer { lock.unlock() }
        items[key] = nil
    }
}

#if canImport(Security)
/// The App Group Keychain. The App Group itself is the access group: an app's Keychain access groups include its
/// application groups, so the app and both extensions reach the same items through the app-groups entitlement.
public final class AppGroupKeychain: SecureStore {
    public static let shared = AppGroupKeychain()
    public static let service = "dev.pill.app"
    public static let defaultAppGroup = "group.dev.pill.app"

    /// The App Group, from the bundle's `PillAppGroup` Info.plist key (`$(PILL_APP_GROUP)`, which a dogfood build may
    /// override): the app and each extension carry it, so all three agree with their own entitlements.
    public static let accessGroup: String = {
        if let group = Bundle.main.object(forInfoDictionaryKey: "PillAppGroup") as? String, !group.isEmpty, !group.contains("$(") {
            return group
        }
        return defaultAppGroup
    }()

    public init() {}

    private func query(_ key: String) -> [String: Any] {
        var q: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Self.service,
            kSecAttrAccount as String: key,
            kSecAttrAccessGroup as String: Self.accessGroup,
        ]
        #if os(macOS)
        q[kSecUseDataProtectionKeychain as String] = true
        #endif
        return q
    }

    public func data(for key: String) throws -> Data? {
        guard PillKeys.isValid(key) else { throw SecureStoreError.badKey }
        var q = query(key)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        let status = SecItemCopyMatching(q as CFDictionary, &out)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess else { throw SecureStoreError.status(status) }
        return out as? Data
    }

    public func set(_ data: Data, for key: String) throws {
        guard PillKeys.isValid(key) else { throw SecureStoreError.badKey }
        let attributes: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        let status = SecItemUpdate(query(key) as CFDictionary, attributes as CFDictionary)
        if status == errSecSuccess { return }
        guard status == errSecItemNotFound else { throw SecureStoreError.status(status) }
        let add = query(key).merging(attributes) { _, new in new }
        let added = SecItemAdd(add as CFDictionary, nil)
        guard added == errSecSuccess else { throw SecureStoreError.status(added) }
    }

    public func delete(_ key: String) throws {
        guard PillKeys.isValid(key) else { throw SecureStoreError.badKey }
        let status = SecItemDelete(query(key) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw SecureStoreError.status(status) }
    }
}
#endif
