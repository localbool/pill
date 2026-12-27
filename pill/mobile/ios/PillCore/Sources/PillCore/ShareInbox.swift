// What the share extension does with what another app shared, kept free of UIKit so it is tested on any platform.
//
// The extension never opens Pill: it reads the shared link, text, Safari page or files, lets the person pick where it
// goes (the Assistant or a synced project) and add a note, stages any files on disk (`ShareFileStore`), keeps the
// share in the App Group Keychain as `share.pending` (only once Pill is paired), and ends on the Saved pill
// (`Draft saved in <place>`) or a message sheet. Pill takes the share the next time it comes to the front (`PillNativePlugin` offers `pill://share` while one
// is waiting); nothing is ever sent on its own.

import Foundation

public enum ShareInbox {
    /// What the sheet ends on: the Saved pill, or a message sheet (a title, one line under it, Close).
    public enum Outcome: Equatable {
        case saved
        case notPaired
        case empty
        case failed
        /// Files were shared but could not be staged (no App Group container), and nothing else came with them.
        case filesUnavailable

        /// The title: `Draft saved` (then ` in <place>`), or a message's.
        public var message: String {
            switch self {
            case .saved: return ShareInbox.savedLead
            case .notPaired: return NSLocalizedString("Pair Pill first", comment: "")
            case .empty: return NSLocalizedString("Nothing to share", comment: "")
            case .failed: return NSLocalizedString("Couldn't save", comment: "")
            case .filesUnavailable: return NSLocalizedString("Files unavailable", comment: "")
            }
        }

        /// The one line under a message's title, saying what to do; none for a save.
        public var detail: String? {
            switch self {
            case .saved: return nil
            case .notPaired: return NSLocalizedString("Sign in to Pill, then share again.", comment: "")
            case .empty: return NSLocalizedString("Pill takes photos, files, audio, links and text.", comment: "")
            case .failed: return NSLocalizedString("Share it again.", comment: "")
            case .filesUnavailable: return NSLocalizedString("Share a link or text instead.", comment: "")
            }
        }

        /// Whether it goes away on its own: only a save's pill. A message stays, with Close, until it is read.
        public var dismissesItself: Bool { self == .saved }

        /// Whole, as announced: `Draft saved in <place>` for a save, the title otherwise.
        public func message(to destination: String?) -> String {
            guard self == .saved, let destination, !destination.isEmpty else { return message }
            return message + ShareInbox.placePart(destination)
        }
    }

    /// Save's first half, and the Saved pill's: `draft` is what tells the person nothing is sent.
    public static var saveLead: String { NSLocalizedString("Save draft", comment: "") }
    public static var savedLead: String { NSLocalizedString("Draft saved", comment: "") }

    /// The half that names the place, ` in <place>`: drawn in the second colour, and the half that shortens.
    public static func placePart(_ place: String) -> String { Say.fill(NSLocalizedString(" in %@", comment: "After Save draft or Draft saved: the place"), place) }

    /// Save's whole sentence, as read out: `Save draft in <place>`.
    public static func saveTitle(_ place: String) -> String { saveLead + placePart(place) }

    /// The vault key the web client keeps the hub's device token under once paired (`HUB_TOKEN`,
    /// `client/app/src/shell/link.ts`); only whether it is there is read, never its value.
    public static let hubTokenKey = "hub.token"

    /// Whether Pill on this device is paired with a hub: the device token in the vault, or (an install whose vault write
    /// failed, or from before the token moved there) the push registration's hub. Signing out deletes both. Throws when
    /// neither is found and a read failed (a profile without the App Group, a locked Keychain), so a paired person is
    /// never told to pair because the Keychain could not be read.
    public static func isPaired(store: SecureStore) throws -> Bool {
        var failure: Error?
        for key in [hubTokenKey, PillKeys.pushHubId] {
            do {
                if let data = try store.data(for: key), !data.isEmpty { return true }
            } catch {
                failure = failure ?? error
            }
        }
        if let failure { throw failure }
        return false
    }

    /// Keeps the share for Pill to take, when there is something to keep and Pill is paired. A Keychain that cannot be
    /// read or written is `.failed`, never `.notPaired`.
    ///
    /// A share saved over an older one still waiting lets the older one's staged files go (`files`), as Android does:
    /// only the newest share is ever taken.
    public static func save(_ share: PendingShare, store: SecureStore, files: ShareFileStore? = nil) -> Outcome {
        let share = share.capped()
        guard !share.isEmpty else { return .empty }
        do {
            guard try isPaired(store: store) else { return .notPaired }
            let older = PendingShare.peek(in: store)?.batchId
            try share.save(to: store)
            if let older, older != share.batchId { try? files?.release(batchId: older) }
            return .saved
        } catch {
            return .failed
        }
    }

    /// The Darwin notification the share extension posts once it has saved a share, so a Pill that is already in the
    /// front (beside the host app in Split View, Slide Over or Stage Manager, with no `didBecomeActive` to come) offers
    /// it at once. Scoped by the App Group both sides carry; it carries nothing but its name.
    public static func savedNotificationName(appGroup: String) -> String {
        appGroup + ".share.saved"
    }

    /// Keys of the object Safari's preprocessing script (`SharePreprocessing.js`) hands back under
    /// `NSExtensionJavaScriptPreprocessingResultsKey`.
    public enum PageKey {
        public static let url = "url"
        public static let title = "title"
        public static let selection = "selection"
    }

    /// What was shared, from the extension item's parts. A Safari page's own results come first (its address, its
    /// title, the text selected on it), and the item's attachments and title fill in whatever they leave out. A page's
    /// address is kept only when it is a web address (`http`/`https`).
    ///
    /// `moreURLs`: links shared beside the first (up to the extension's five), kept one to a line after the words
    /// rather than dropped; the one kept as `url`, and repeats, are said once.
    public static func share(itemTitle: String?, url: String?, text: String?, contentText: String?, page: [String: Any]?, moreURLs: [String] = []) -> PendingShare {
        let pageURL = (page?[PageKey.url] as? String).flatMap(webAddress)
        let pageTitle = nonBlank(page?[PageKey.title] as? String)
        let selection = nonBlank(page?[PageKey.selection] as? String)
        let link = pageURL ?? nonBlank(url)
        var words = selection ?? nonBlank(text) ?? nonBlank(contentText)
        var seen = Set([link?.trimmingCharacters(in: .whitespacesAndNewlines)].compactMap { $0 })
        var extra: [String] = []
        for raw in moreURLs {
            guard let more = nonBlank(raw)?.trimmingCharacters(in: .whitespacesAndNewlines), !seen.contains(more) else { continue }
            seen.insert(more)
            if words?.contains(more) == true { continue }
            extra.append(more)
        }
        if !extra.isEmpty {
            let lines = extra.joined(separator: "\n")
            words = words.map { $0 + "\n\n" + lines } ?? lines
        }
        return PendingShare(title: pageTitle ?? nonBlank(itemTitle), text: words, url: link)
    }

    /// Whether Safari's page results carry a web address: when they do not (no page, or `about:`/`file:`), the same
    /// attachment is read as a link or text instead.
    public static func pageHasWebAddress(_ page: [String: Any]?) -> Bool {
        (page?[PageKey.url] as? String).flatMap(webAddress) != nil
    }

    static func webAddress(_ text: String) -> String? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let scheme = URL(string: trimmed)?.scheme?.lowercased(), scheme == "http" || scheme == "https" else { return nil }
        return trimmed
    }

    static func nonBlank(_ text: String?) -> String? {
        guard let text, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        return text
    }
}

extension ShareInbox {
    /// The person's note put before what was shared, a blank line between; the shared words alone when there is no note.
    public static func withNote(_ share: PendingShare, note: String?) -> PendingShare {
        guard let note = nonBlank(note?.trimmingCharacters(in: .whitespacesAndNewlines)) else { return share }
        var out = share
        out.text = share.text.map { note + "\n\n" + $0 } ?? note
        return out
    }

    /// What kind of thing a tile shows.
    public enum ChipKind: String {
        case image, pdf, audio, file, url, text

        /// The kind as read out at the head of a tile (`Photo, IMG_2041.HEIC, 2.4 MB`); never shown.
        public var spoken: String {
            switch self {
            case .image: return NSLocalizedString("Photo", comment: "")
            case .pdf, .file: return NSLocalizedString("File", comment: "")
            case .audio: return NSLocalizedString("Audio", comment: "")
            case .url: return NSLocalizedString("Link", comment: "")
            case .text: return NSLocalizedString("Text", comment: "")
            }
        }
    }

    /// The kind of a staged file, from its MIME type.
    public static func chipKind(mime: String) -> ChipKind {
        let m = mime.lowercased()
        if m.hasPrefix("image/") { return .image }
        if m == "application/pdf" { return .pdf }
        if m.hasPrefix("audio/") { return .audio }
        return .file
    }

    /// One tile of what came in: its kind, its name and one fact under it, in sentence case, with no mid-dots.
    public struct Tile: Equatable {
        public var kind: ChipKind
        public var name: String
        public var fact: String

        public init(kind: ChipKind, name: String, fact: String) {
            self.kind = kind
            self.name = name
            self.fact = fact
        }

        /// What VoiceOver reads for the tile, as one element: `Photo, IMG_2041.HEIC, 2.4 MB`.
        public var spoken: String { [kind.spoken, name, fact].joined(separator: Say.separator) }
    }

    /// A staged file's tile: its name, then its size (`1.2 MB`).
    public static func fileTile(kind: ChipKind, name: String, size: Int64) -> Tile {
        Tile(kind: kind, name: name, fact: sizeToken(size))
    }

    /// A link's tile: the page's title, then its host; with no title, the host, then `Link`.
    public static func linkTile(url: String, title: String?) -> Tile {
        let host = hostToken(url)
        if let title = nonBlank(title)?.trimmingCharacters(in: .whitespacesAndNewlines) {
            return Tile(kind: .url, name: title, fact: host)
        }
        return Tile(kind: .url, name: host, fact: ChipKind.url.spoken)
    }

    /// Words' tile: their first line (the sheet cuts it at its end), then `Text`.
    public static func textTile(_ text: String) -> Tile {
        Tile(kind: .text, name: firstLine(text), fact: ChipKind.text.spoken)
    }

    /// The first line that is not blank, trimmed and held to 200 characters.
    public static func firstLine(_ text: String) -> String {
        let line = text.split(whereSeparator: \.isNewline).lazy
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .first { !$0.isEmpty } ?? text.trimmingCharacters(in: .whitespacesAndNewlines)
        return String(line.prefix(200))
    }

    /// A size as a tile says it: `512 B`, `340 KB`, `1.2 MB` (1024-based, one decimal under 10).
    public static func sizeToken(_ bytes: Int64) -> String {
        let units = ["B", "KB", "MB", "GB"]
        var value = Double(max(0, bytes))
        var unit = 0
        while value >= 1024, unit < units.count - 1 {
            value /= 1024
            unit += 1
        }
        if unit == 0 { return "\(Int(value)) B" }
        let rounded = value < 10 ? (value * 10).rounded() / 10 : value.rounded()
        let text = rounded == rounded.rounded() ? String(Int(rounded)) : String(format: "%.1f", rounded)
        return "\(text) \(units[unit])"
    }

    /// A link's host for its tile (without `www.`), or the link itself cut short.
    public static func hostToken(_ link: String) -> String {
        if let host = URL(string: link)?.host, !host.isEmpty {
            return host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
        }
        return String(link.prefix(40))
    }
}

extension PendingShare {
    /// Whether a share is waiting for Pill to take, without taking it.
    public static func isWaiting(in store: SecureStore) -> Bool {
        guard let data = try? store.data(for: PillKeys.pendingShare) else { return false }
        return !data.isEmpty
    }
}
