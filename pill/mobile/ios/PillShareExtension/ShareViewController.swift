// "Share to Pill" from another app: reads what was shared (links, text, from Safari the page's address, title and
// selection through `SharePreprocessing.js`, and photos, PDFs, voice memos and other files), and once Pill is paired
// shows a bottom sheet as tall as its content (`ShareSheetView`): what came in, an optional note, and where it goes (the
// Assistant or any synced open project). `Save draft in <place>` keeps it in the App Group Keychain as `share.pending`,
// its files staged on disk in the App Group container (`ShareFileStore`); the sheet slides off and the Saved pill,
// `Draft saved in <place>`, shows a moment (or until a tap), then the person is back in the app they shared from.
// Unpaired, empty, files that cannot be staged or a save that fails show a message sheet instead (`ShareOutcomeView`):
// a title, one line of what to do, Glossy Buddy and Close, which stays until Close.
//
// The extension never opens Pill (iOS gives a share extension no supported way to): Pill takes the share the next
// time it comes to the front, when `PillNativePlugin` offers `pill://share` to the web app while one is waiting. What
// was shared is placed in Pill as a draft and its files as attachments; nothing is ever sent on its own.

import PillCore
import SwiftUI
import UIKit
import UniformTypeIdentifiers

final class ShareViewController: UIViewController {
    private var started = false
    private var finished = false
    private var sheet: UIHostingController<ShareSheetView>?
    private var sheetModel: ShareSheetModel?
    private var outcomeCard: UIHostingController<ShareOutcomeView>?
    /// The staged files' batch, until it is saved (then the web app lets it go) or dropped.
    private var batch: ShareFileStore.Batch?
    private lazy var fileStore: ShareFileStore? = ShareFileStore.appGroup(AppGroupKeychain.accessGroup)

    /// How long the Saved pill stays; longer while VoiceOver reads it out. A message stays until Close.
    private static var shownFor: TimeInterval { UIAccessibility.isVoiceOverRunning ? 3 : 1.4 }

    // The whole screen, over the app shared from (with `NSExtensionShareWantsFullScreenPresentation` in Info.plist):
    // without it iOS wraps the extension in an opaque full-height card. Pill draws its own scrim (`ShareTone.scrim`).
    override init(nibName nibNameOrNil: String?, bundle nibBundleOrNil: Bundle?) {
        super.init(nibName: nibNameOrNil, bundle: nibBundleOrNil)
        modalPresentationStyle = .overFullScreen
    }

    required init?(coder: NSCoder) {
        super.init(coder: coder)
        modalPresentationStyle = .overFullScreen
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .clear
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard !started else { return }
        started = true
        Task { await handOff() }
    }

    // MARK: - Reading the share

    @MainActor
    private func handOff() async {
        let store = AppGroupKeychain.shared
        // Paired first: nothing is staged for a Pill that cannot take it.
        do {
            guard try ShareInbox.isPaired(store: store) else { return show(.notPaired) }
        } catch {
            return show(.failed)
        }

        let items = extensionContext?.inputItems.compactMap { $0 as? NSExtensionItem } ?? []
        let item = items.first
        let providers = items.flatMap { $0.attachments ?? [] }
        let wantsFiles = providers.contains { ShareReader.fileType($0) != nil }
        // The batch a share still waiting names is kept by the sweep (a day, not an hour): Pill may not have taken it yet.
        if wantsFiles, let fileStore { batch = try? fileStore.newBatch(keeping: PendingShare.waitingBatch(in: store)) }
        let filesUnavailable = wantsFiles && batch == nil
        var page: [String: Any]?
        var url: String?
        var text: String?
        /// Links shared beside the first: kept in the words, never dropped.
        var moreURLs: [String] = []
        var files: [ShareAttachment] = []
        for provider in providers {
            if page == nil, provider.hasItemConformingToTypeIdentifier(UTType.propertyList.identifier) {
                page = await ShareReader.loadPage(provider)
                // A page with a web address is the whole share; without one (no results, `about:`, `file:`), the same
                // attachment is still read as a link or text below.
                if ShareInbox.pageHasWebAddress(page) { continue }
            }
            if let type = ShareReader.fileType(provider) {
                if let batch, let staged = await ShareReader.stage(provider, type, into: batch) { files.append(staged) }
                continue
            }
            if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
                if let link = await ShareReader.load(provider, UTType.url.identifier) {
                    if url == nil { url = link } else { moreURLs.append(link) }
                }
            } else if text == nil, provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
                text = await ShareReader.load(provider, UTType.plainText.identifier)
            }
        }
        let words = ShareInbox.share(
            itemTitle: item?.attributedTitle?.string,
            url: url,
            text: text,
            contentText: item?.attributedContentText?.string,
            page: page,
            moreURLs: moreURLs
        ).capped()
        let skipped = batch?.skipped ?? 0
        if words.isEmpty && files.isEmpty {
            dropBatch()
            // Files shared that could not be staged at all (no App Group container): said as that, not as nothing.
            return show(filesUnavailable ? .filesUnavailable : .empty)
        }
        let targets = ShareTargets.load(from: store) ?? ShareTargets(assistantName: nil, projects: [], updatedAt: 0)
        let model = ShareSheetModel(
            words: words,
            files: files,
            skipped: skipped,
            filesUnavailable: filesUnavailable,
            targets: targets,
            recents: ShareRecents.load(from: store).ids,
            readPicture: { [icons = ShareIconStore.appGroup(AppGroupKeychain.accessGroup)] in icons?.url(for: $0).flatMap(Thumbnail.icon) }
        )
        model.onCancel = { [weak self] in self?.cancel() }
        model.onSave = { [weak self] destination, note in self?.save(words, files: files, destination: destination, note: note, targets: targets) }
        present(model)
    }

    // MARK: - The sheet

    @MainActor
    private func present(_ model: ShareSheetModel) {
        let host = UIHostingController(rootView: ShareSheetView(model: model))
        host.view.backgroundColor = .clear
        addChild(host)
        host.view.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(host.view)
        NSLayoutConstraint.activate([
            host.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            host.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            host.view.topAnchor.constraint(equalTo: view.topAnchor),
            host.view.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])
        host.didMove(toParent: self)
        sheet = host
        sheetModel = model
    }

    @MainActor
    private func dismissSheet() {
        guard let sheet else { return }
        sheet.willMove(toParent: nil)
        sheet.view.removeFromSuperview()
        sheet.removeFromParent()
        self.sheet = nil
        sheetModel = nil
    }

    @MainActor
    private func save(_ words: PendingShare, files: [ShareAttachment], destination: ShareDestination, note: String, targets: ShareTargets) {
        var share = ShareInbox.withNote(words, note: note)
        share.destination = destination
        if let batch, !files.isEmpty {
            share.batchId = batch.id
            share.files = files.map(\.file)
        } else {
            // Words only (every file skipped): the empty folder goes now, not at the hour's sweep.
            dropBatch()
        }
        // An older share still waiting has its staged files let go of as this one replaces it.
        let outcome = ShareInbox.save(share, store: AppGroupKeychain.shared, files: fileStore)
        if outcome != .saved { dropBatch() }
        if outcome == .saved {
            Self.announceSaved()
            // A save to a project is the newest recent (`share.recents`); the Assistant never is.
            try? ShareRecents.record(destination, in: AppGroupKeychain.shared)
        }
        let place = destination.displayName(assistantName: targets.assistantName)
        slideSheetAway { [weak self] in self?.show(outcome, to: place) }
    }

    /// The sheet slides off and the scrim fades with it (220 ms, ease-in; a cross-fade with Reduce Motion), then goes.
    @MainActor
    private func slideSheetAway(then next: @escaping @MainActor () -> Void) {
        guard sheet != nil, let model = sheetModel else { return next() }
        withAnimation(.easeIn(duration: 0.22)) { model.leaving = true }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.22) { [weak self] in
            self?.dismissSheet()
            next()
        }
    }

    @MainActor
    private func cancel() {
        guard !finished else { return }
        finished = true
        dropBatch()
        extensionContext?.cancelRequest(withError: NSError(domain: NSCocoaErrorDomain, code: NSUserCancelledError))
    }

    /// Lets go of files staged for a share that was not saved.
    private func dropBatch() {
        if let batch, let fileStore { try? fileStore.release(batchId: batch.id) }
        batch = nil
    }

    /// Tells a Pill already in the front (beside this app on an iPad) that a share is waiting; it carries nothing else.
    private static func announceSaved() {
        let name = ShareInbox.savedNotificationName(appGroup: AppGroupKeychain.accessGroup) as CFString
        CFNotificationCenterPostNotification(CFNotificationCenterGetDarwinNotifyCenter(), CFNotificationName(name), nil, nil, true)
    }

    // MARK: - The Saved pill, or a message

    /// The Saved pill or a message sheet (`ShareOutcomeView`, which draws its own entrance), Dark or Light by the trait
    /// collection. The pill goes on its own after a moment, or on a tap; a message stays, with Close, until it is read.
    @MainActor
    private func show(_ outcome: ShareInbox.Outcome, to destination: String? = nil) {
        let message = outcome.message(to: destination)
        let host = UIHostingController(rootView: ShareOutcomeView(outcome: outcome, place: destination) { [weak self] in self?.finish() })
        host.view.backgroundColor = .clear
        addChild(host)
        host.view.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(host.view)
        NSLayoutConstraint.activate([
            host.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            host.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            host.view.topAnchor.constraint(equalTo: view.topAnchor),
            host.view.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])
        host.didMove(toParent: self)
        outcomeCard = host

        UIAccessibility.post(notification: .announcement, argument: [message, outcome.detail].compactMap { $0 }.joined(separator: NSLocalizedString("sentence.separator", value: ". ", comment: "Between a title and its line, read out")))
        let haptic = UINotificationFeedbackGenerator()
        haptic.notificationOccurred(outcome == .saved ? .success : .warning)

        guard outcome.dismissesItself else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.shownFor) { [weak self] in self?.finish() }
    }

    @MainActor
    private func finish() {
        guard !finished else { return }
        finished = true
        UIView.animate(withDuration: 0.18, animations: {
            self.view.subviews.forEach { $0.alpha = 0 }
        }, completion: { _ in
            self.extensionContext?.completeRequest(returningItems: nil)
        })
    }
}

/// Reading what was shared, off the main actor: the providers answer on their own queues, and a file is staged there
/// while its temporary copy still exists.
enum ShareReader {
    /// The kind a provider is staged as a file: a picture, a PDF, a recording, or any file shared by its address.
    static func fileType(_ provider: NSItemProvider) -> UTType? {
        for type in [UTType.image, UTType.pdf, UTType.audio] where provider.hasItemConformingToTypeIdentifier(type.identifier) {
            return type
        }
        if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) { return .fileURL }
        return nil
    }

    /// Stages one file as the provider hands it over: copied a piece at a time while its temporary copy is still
    /// there (it goes once the completion returns), never read whole into memory.
    static func stage(_ provider: NSItemProvider, _ type: UTType, into batch: ShareFileStore.Batch) async -> ShareAttachment? {
        // The provider's own type that is this kind (`public.heic` for an image), so the file keeps its format.
        let identifier = provider.registeredTypeIdentifiers.first { UTType($0)?.conforms(to: type) == true } ?? type.identifier
        if type == .fileURL {
            return await withCheckedContinuation { continuation in
                provider.loadItem(forTypeIdentifier: UTType.fileURL.identifier, options: nil) { value, _ in
                    let file = (value as? URL) ?? (value as? Data).flatMap { URL(dataRepresentation: $0, relativeTo: nil) }
                    guard let file, file.isFileURL else {
                        batch.skip()
                        return continuation.resume(returning: nil)
                    }
                    let scoped = file.startAccessingSecurityScopedResource()
                    defer { if scoped { file.stopAccessingSecurityScopedResource() } }
                    continuation.resume(returning: ShareReader.stageFile(file, suggested: provider.suggestedName, into: batch))
                }
            }
        }
        return await withCheckedContinuation { continuation in
            _ = provider.loadFileRepresentation(forTypeIdentifier: identifier) { file, _ in
                guard let file else {
                    batch.skip()
                    return continuation.resume(returning: nil)
                }
                var name = provider.suggestedName ?? file.deletingPathExtension().lastPathComponent
                let ext = file.pathExtension.isEmpty ? (UTType(identifier)?.preferredFilenameExtension ?? "") : file.pathExtension
                if !ext.isEmpty, (name as NSString).pathExtension.isEmpty { name += "." + ext }
                continuation.resume(returning: ShareReader.stageFile(file, suggested: name, into: batch))
            }
        }
    }

    static func stageFile(_ file: URL, suggested: String?, into batch: ShareFileStore.Batch) -> ShareAttachment? {
        var name = suggested ?? file.lastPathComponent
        if (name as NSString).pathExtension.isEmpty, !file.pathExtension.isEmpty { name += "." + file.pathExtension }
        let mime = UTType(filenameExtension: (name as NSString).pathExtension)?.preferredMIMEType
            ?? UTType(filenameExtension: file.pathExtension)?.preferredMIMEType
        guard let staged = batch.add(from: file, name: name, mime: mime) else { return nil }
        let path = batch.dir.appendingPathComponent("\(staged.id)-\(staged.name)")
        let kind = ShareInbox.chipKind(mime: staged.mime)
        return ShareAttachment(file: staged, kind: kind, thumbnail: kind == .image ? Thumbnail.make(path) : nil)
    }

    /// One attachment as text: a URL's absolute string, or the plain text itself.
    static func load(_ provider: NSItemProvider, _ type: String) async -> String? {
        await withCheckedContinuation { continuation in
            provider.loadItem(forTypeIdentifier: type, options: nil) { value, _ in
                switch value {
                case let url as URL:
                    continuation.resume(returning: url.isFileURL ? nil : url.absoluteString)
                case let string as String:
                    continuation.resume(returning: string)
                case let data as Data:
                    continuation.resume(returning: String(data: data, encoding: .utf8))
                default:
                    continuation.resume(returning: nil)
                }
            }
        }
    }

    /// Safari's page, as `SharePreprocessing.js` handed it back: `{url, title, selection}` under
    /// `NSExtensionJavaScriptPreprocessingResultsKey`.
    static func loadPage(_ provider: NSItemProvider) async -> [String: Any]? {
        await withCheckedContinuation { continuation in
            provider.loadItem(forTypeIdentifier: UTType.propertyList.identifier, options: nil) { value, _ in
                let results = (value as? NSDictionary)?[NSExtensionJavaScriptPreprocessingResultsKey] as? [String: Any]
                continuation.resume(returning: results)
            }
        }
    }
}
