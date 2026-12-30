// The share sheet's SwiftUI (hosted by `ShareViewController`; waves/active #41744). A bottom sheet as tall as its
// content, with no section labels, borders or dividers: a grabber, a header (Glossy Buddy's small cut, `Share to Pill`,
// `3 items`, a close circle), what came in as a lane of tiles (a photo is a bare thumbnail; anything else a glyph, a
// name and one fact), tokens when something was left out, a note, the places in two columns (the Assistant first, the
// one chosen in the strong tone), and one strong capsule: `Save draft in <place>`. After it, the Saved pill
// (`Draft saved in <place>`) or a message sheet (`ShareOutcomeView`).

// In the app itself, only a Debug build compiles it (the share sheet's visual preview, `DebugSharePreview`): a
// Release app carries none of it.
#if DEBUG || PILL_SHARE_EXTENSION
import ImageIO
import PillCore
import SwiftUI
import UIKit

/// A staged file as the sheet shows it.
struct ShareAttachment {
    let file: SharedFile
    let kind: ShareInbox.ChipKind
    let thumbnail: UIImage?
}

/// A small picture of a staged image, read down to its size by ImageIO (never the whole picture in memory).
enum Thumbnail {
    static func make(_ url: URL, maxPixel: Int = 192) -> UIImage? {
        guard let source = CGImageSourceCreateWithURL(url as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary) else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: maxPixel,
        ]
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
        return UIImage(cgImage: image)
    }

    /// A project's kept picture. It was sent at 80 a side: one that says it is far larger is not read at all, since few
    /// bytes can unpack to more than the extension's memory.
    static func icon(_ url: URL) -> UIImage? {
        guard let source = CGImageSourceCreateWithURL(url as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary),
              let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = properties[kCGImagePropertyPixelWidth] as? Int, let height = properties[kCGImagePropertyPixelHeight] as? Int,
              (1...1024).contains(width), (1...1024).contains(height) else { return nil }
        return make(url, maxPixel: 80)
    }
}

@MainActor
final class ShareSheetModel: ObservableObject {
    /// One tile: its words (`ShareInbox.Tile`), its glyph, and a photo's thumbnail (then the tile is the picture alone).
    struct Item: Identifiable {
        let id: String
        let tile: ShareInbox.Tile
        let glyph: String
        let thumbnail: UIImage?
        /// A file's name keeps both ends (cut in its middle); a title or text is cut at its end.
        let cutsInMiddle: Bool

        var isPhoto: Bool { thumbnail != nil }
    }

    /// One place to save to: the Assistant, or a synced project with its picture, capsule or glyph (none: its letter).
    struct Place: Identifiable {
        let id: String
        let destination: ShareDestination
        let name: String
        /// A glyph's image set, tinted by the sheet.
        let glyph: String?
        /// A capsule's name (`ShareArt.capsule`), and where a picture is kept: drawn in their own colours.
        var capsule: String?
        var picture: String?
        let isAssistant: Bool

        /// The name's first whole character (an emoji or an accented letter is never cut), upper-cased.
        var letter: String { name.trimmingCharacters(in: .whitespaces).first.map { String($0).uppercased() } ?? "P" }
    }

    @Published var note = ""
    @Published var selected: ShareDestination = .assistant
    @Published private(set) var saving = false
    /// The project chosen from `All projects` in this sheet: it takes the grid's second cell.
    @Published private(set) var picked: String?
    /// The list of every project is showing instead of the sheet (#43189 section D).
    @Published var showingList = false
    @Published var query = ""
    /// The sheet and its scrim are on their way out (after Save).
    @Published var leaving = false
    /// Debug preview only: the list opens with its field focused (the `fifty-search` capture).
    var focusSearchOnOpen = false

    let items: [Item]
    let skipped: Int
    let filesUnavailable: Bool
    let assistantName: String
    let targets: ShareTargets
    /// Project ids last shared to on this phone, newest first (`share.recents`).
    let recents: [String]
    let assistant: Place
    /// Every project, in the app's order: the list's rows.
    let projects: [Place]

    var onSave: (@MainActor (ShareDestination, String) -> Void)?
    var onCancel: (@MainActor () -> Void)?

    /// Reads a project's picture by where it is kept; nil when it is not there, or cannot be read.
    private let readPicture: (String) -> UIImage?
    /// Each picture read, once (`.some(nil)`: it could not be).
    private var pictures: [String: UIImage?] = [:]

    init(
        words: PendingShare,
        files: [ShareAttachment],
        skipped: Int,
        filesUnavailable: Bool,
        targets: ShareTargets,
        recents: [String] = [],
        selected: ShareDestination = .assistant,
        picked: String? = nil,
        readPicture: @escaping (String) -> UIImage? = { _ in nil }
    ) {
        self.readPicture = readPicture
        var items: [Item] = files.map { f in
            Item(
                id: f.file.id,
                tile: ShareInbox.fileTile(kind: f.kind, name: f.file.name, size: f.file.size),
                glyph: Self.glyph(f.kind),
                thumbnail: f.kind == .image ? f.thumbnail : nil,
                cutsInMiddle: true
            )
        }
        if let url = words.url {
            items.append(Item(id: "url", tile: ShareInbox.linkTile(url: url, title: words.title), glyph: ShareArt.link, thumbnail: nil, cutsInMiddle: false))
        }
        if let text = words.text {
            items.append(Item(id: "text", tile: ShareInbox.textTile(text), glyph: ShareArt.words, thumbnail: nil, cutsInMiddle: false))
        } else if words.url == nil, let title = words.title {
            items.append(Item(id: "title", tile: ShareInbox.textTile(title), glyph: ShareArt.words, thumbnail: nil, cutsInMiddle: false))
        }
        self.items = items
        self.skipped = skipped
        self.filesUnavailable = filesUnavailable
        self.targets = targets
        self.recents = recents
        assistantName = targets.assistantName
        assistant = Place(id: "assistant", destination: .assistant, name: Say.assistant(targets.assistantName), glyph: ShareArt.bubble, isAssistant: true)
        projects = targets.projects.map(Self.place)
        self.picked = picked.flatMap { id in targets.projects.contains { $0.id == id } ? id : nil }
        self.selected = targets.destinations.contains(selected) ? selected : .assistant
    }

    private static func place(_ p: ShareTargets.Project) -> Place {
        Place(
            id: "p:" + p.id,
            destination: .project(id: p.id, name: p.name),
            name: p.name,
            glyph: ShareArt.glyph(p.glyph),
            capsule: p.glyph.flatMap { ShareTargets.capsules.contains($0) ? $0 : nil },
            picture: p.picture,
            isAssistant: false
        )
    }

    /// A place's picture, read as it is first drawn and kept while the sheet is up; nil: its letter shows.
    func picture(of place: Place) -> UIImage? {
        guard let at = place.picture else { return nil }
        if let read = pictures[at] { return read }
        let image = readPicture(at)
        pictures[at] = .some(image)
        return image
    }

    /// The grid's places (the Assistant first) and whether `All projects` ends it: at most three rows.
    func grid(oneColumn: Bool) -> (places: [Place], showsAllProjects: Bool) {
        let grid = SharePlaces.grid(targets: targets, recents: recents, picked: picked, oneColumn: oneColumn)
        if grid.hidden { return ([], false) }
        return ([assistant] + grid.projects.map(Self.place), grid.showsAllProjects)
    }

    /// The list's rows for what is typed, in the app's order.
    var matches: [Place] {
        SharePlaces.filter(targets.projects, query).map(Self.place)
    }

    func name(of destination: ShareDestination) -> String {
        destination.displayName(assistantName: assistantName)
    }

    var selectedName: String { name(of: selected) }

    func choose(_ destination: ShareDestination) {
        guard !saving, destination != selected else { return }
        UISelectionFeedbackGenerator().selectionChanged()
        selected = destination
    }

    /// A row chosen in the list: it becomes the grid's second cell, chosen, and the sheet comes back (section F).
    func pick(_ place: Place) {
        guard !saving, let id = place.destination.projectId else { return }
        UISelectionFeedbackGenerator().selectionChanged()
        picked = id
        selected = place.destination
        query = ""
        showingList = false
    }

    func save() {
        guard !saving else { return }
        saving = true
        onSave?(selected, note)
    }

    func cancel() {
        guard !saving else { return }
        onCancel?()
    }

    private static func glyph(_ kind: ShareInbox.ChipKind) -> String {
        switch kind {
        case .image: return ShareArt.img
        case .pdf, .file: return ShareArt.doc
        case .audio: return ShareArt.mic
        case .url: return ShareArt.link
        case .text: return ShareArt.words
        }
    }
}

struct ShareSheetView: View {
    @ObservedObject var model: ShareSheetModel
    @Environment(\.sizeCategory) private var sizeCategory
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// How far the grabber line has been pulled down.
    @State private var pull: CGFloat = 0
    /// The height tiles, tokens, note and places take laid out whole: the scroll view is never taller.
    @State private var contentHeight: CGFloat = 0
    /// The sheet and the scrim are up (they rise and fade in together).
    @State private var appeared = false
    @FocusState private var searchFocused: Bool
    @AccessibilityFocusState private var backFocused: Bool
    /// The match count last announced in the list (nil: none yet), so only a change is read out.
    @State private var announcedMatches: Int?

    private var up: Bool { appeared && !model.leaving }

    var body: some View {
        ZStack(alignment: .bottom) {
            // Pill's own scrim over the whole screen, status bar included (section 7.2): a tap cancels the share, or
            // from the list returns to the sheet (nothing in the list cancels).
            ShareTone.scrim
                .ignoresSafeArea()
                .opacity(up ? 1 : 0)
                .contentShape(Rectangle())
                .onTapGesture { model.showingList ? closeList() : model.cancel() }
                .accessibilityHidden(true)
            if up {
                ground
                    .frame(maxWidth: 560)
                    .offset(y: pull)
                    // It never reaches the status bar: its top stays 12 below it.
                    .padding(.top, 12)
                    .transition(reduceMotion ? .opacity : .move(edge: .bottom))
            }
        }
        .onAppear { withAnimation(reduceMotion ? .easeOut(duration: 0.18) : .easeOut(duration: 0.2)) { appeared = true } }
    }

    /// One ground for both states: its top travels between the sheet's height and the list's (section 13.H) while
    /// what it holds cross-fades.
    private var ground: some View {
        VStack(spacing: 0) {
            VStack(spacing: 0) {
                ShareGrabber()
                if !model.showingList { header.padding(.top, 7).transition(fade) }
            }
            .padding(.bottom, model.showingList ? 7 : 0)
            .contentShape(Rectangle())
            .gesture(pullDown)
            if model.showingList {
                list.transition(fade)
            } else {
                sheetBody.transition(fade)
            }
        }
        .frame(maxHeight: model.showingList ? .infinity : nil, alignment: .top)
        .background(ShareSheetGround())
    }

    /// Out in 100 ms, in over 160 ms.
    private var fade: AnyTransition {
        .asymmetric(insertion: .opacity.animation(.easeOut(duration: 0.16).delay(0.06)), removal: .opacity.animation(.easeOut(duration: 0.1)))
    }

    private var sheetBody: some View {
        VStack(spacing: 0) {
            // One scroll view, as tall as its content and no taller: the sheet fits a short share, and a tall one (the
            // keyboard up) scrolls under Save. Built once, so the note keeps its focus and keyboard.
            ScrollView(.vertical, showsIndicators: false) {
                content.background(GeometryReader { g in
                    Color.clear.preference(key: ShareContentHeight.self, value: g.size.height)
                })
            }
            .frame(maxHeight: contentHeight)
            .onPreferenceChange(ShareContentHeight.self) { contentHeight = $0 }
            .scrollBounceBehavior(.basedOnSize)
            .scrollDismissesKeyboard(.interactively)
            saveButton
                .padding(.top, 16)
                .padding(.bottom, 8)
        }
    }

    // MARK: - Header

    private var header: some View {
        HStack(spacing: 0) {
            ShareBuddy(cut: .small, height: 28)
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text("Share to Pill")
                    .shareType(.title)
                    .foregroundColor(ShareTone.text)
                    .lineLimit(1)
                    .accessibilityAddTraits(.isHeader)
                if model.items.count >= 2 {
                    Text(Say.fill(NSLocalizedString("%@ items", comment: ""), "\(model.items.count)"))
                        .shareType(.count)
                        .foregroundColor(ShareTone.second)
                        .lineLimit(1)
                }
            }
            .padding(.leading, 10)
            Spacer(minLength: 8)
            Button { model.cancel() } label: {
                ZStack {
                    Circle().fill(ShareTone.control).frame(width: 30, height: 30)
                    ShareGlyph(asset: ShareArt.close, size: 16, color: ShareTone.text)
                }
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(SharePressStyle())
            // The circle sits at the trailing inset; its 44 pt target reaches past it.
            .padding(.trailing, -7)
            .accessibilityLabel("Close")
        }
        .padding(.horizontal, 20)
        .frame(minHeight: 44)
    }

    /// Pulling the grabber line down past 96 (or flinging it) cancels the share, or from the list returns to the
    /// sheet; less springs back.
    private var pullDown: some Gesture {
        // In the screen's space: the header moves with the finger, so in its own the pull would read half.
        DragGesture(minimumDistance: 8, coordinateSpace: .global)
            .onChanged { value in pull = max(0, value.translation.height) }
            .onEnded { value in
                let far = value.translation.height > 96 || value.predictedEndTranslation.height > 240
                if far, model.showingList {
                    pull = 0
                    closeList()
                } else if far {
                    model.cancel()
                    if model.saving { withAnimation(.spring()) { pull = 0 } }
                } else {
                    withAnimation(reduceMotion ? .easeOut(duration: 0.15) : .spring(response: 0.3, dampingFraction: 0.86)) { pull = 0 }
                }
            }
    }

    // MARK: - Between header and Save

    private var content: some View {
        let grid = model.grid(oneColumn: sizeCategory.isAccessibilityCategory)
        return VStack(alignment: .leading, spacing: 0) {
            if !model.items.isEmpty { items.padding(.top, 12) }
            if model.skipped > 0 || model.filesUnavailable { tokens.padding(.top, 10) }
            noteField.padding(.top, 12).padding(.horizontal, 20)
            if !grid.places.isEmpty { places(grid).padding(.top, 12).padding(.horizontal, 20) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder
    private var items: some View {
        if model.items.count == 1, let one = model.items.first {
            oneTile(one).padding(.horizontal, 20)
        } else {
            // The lane runs under both edges by design: 20 of inset at each end, no indicator.
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(model.items) { tile($0) }
                }
                .padding(.horizontal, 20)
            }
        }
    }

    @ViewBuilder
    private func tile(_ item: ShareSheetModel.Item) -> some View {
        if let thumbnail = item.thumbnail {
            Image(uiImage: thumbnail)
                .resizable()
                .scaledToFill()
                .frame(width: 64, height: 64)
                .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                .accessibilityElement()
                .accessibilityLabel(item.tile.spoken)
                .accessibilityAddTraits(.isImage)
        } else {
            // Sized to its words before it is laid out (at most 232), so a long name is cut where it should be.
            let words = max(shareTextWidth(item.tile.name, .tileName, sizeCategory), shareTextWidth(item.tile.fact, .tileFact, sizeCategory))
            HStack(spacing: 10) {
                ShareGlyph(asset: item.glyph, size: 20, color: ShareTone.second)
                VStack(alignment: .leading, spacing: 0) {
                    Text(item.tile.name)
                        .shareType(.tileName)
                        .foregroundColor(ShareTone.text)
                        .lineLimit(1)
                        .truncationMode(item.cutsInMiddle ? .middle : .tail)
                    Text(item.tile.fact)
                        .shareType(.tileFact)
                        .foregroundColor(ShareTone.second)
                        .lineLimit(1)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.leading, 14)
            .padding(.trailing, 16)
            .padding(.vertical, 8)
            // At least 64 tall: the largest text sizes grow the tile rather than clip it.
            .frame(width: min(232, 14 + 20 + 10 + words + 16), alignment: .leading)
            .frame(minHeight: 64)
            .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(ShareTone.items))
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(item.tile.spoken)
        }
    }

    private func oneTile(_ item: ShareSheetModel.Item) -> some View {
        HStack(spacing: 12) {
            if let thumbnail = item.thumbnail {
                Image(uiImage: thumbnail)
                    .resizable()
                    .scaledToFill()
                    .frame(width: 48, height: 48)
                    .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .accessibilityHidden(true)
            } else {
                ShareGlyph(asset: item.glyph, size: 22, color: ShareTone.second)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(item.tile.name)
                    .shareType(.oneName)
                    .foregroundColor(ShareTone.text)
                    .lineLimit(2)
                    .truncationMode(item.cutsInMiddle ? .middle : .tail)
                    .fixedSize(horizontal: false, vertical: true)
                Text(item.tile.fact)
                    .shareType(.tileFact)
                    .foregroundColor(ShareTone.second)
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.vertical, 12)
        // A photo sits 12 from the leading edge; a glyph 14.
        .padding(.leading, item.isPhoto ? 12 : 14)
        .padding(.trailing, 16)
        .frame(maxWidth: .infinity, minHeight: 72, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(ShareTone.items))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(item.tile.spoken)
    }

    private var tokens: some View {
        HStack(spacing: 8) {
            if model.skipped > 0 { token(NSLocalizedString("Skipped", comment: ""), value: "\(model.skipped)") }
            if model.filesUnavailable { token(NSLocalizedString("Files unavailable", comment: ""), value: nil) }
        }
        .padding(.horizontal, 20)
    }

    private func token(_ label: String, value: String?) -> some View {
        HStack(spacing: 6) {
            Text(label).shareType(.token).foregroundColor(value == nil ? ShareTone.text : ShareTone.second)
            if let value { Text(value).shareType(.tokenValue).foregroundColor(ShareTone.text) }
        }
        .lineLimit(1)
        .padding(.horizontal, 12)
        .padding(.vertical, 4)
        .frame(minHeight: 28)
        .background(Capsule(style: .continuous).fill(ShareTone.control))
        .accessibilityElement(children: .combine)
    }

    private var noteField: some View {
        TextField("", text: $model.note, prompt: Text("Add a note").foregroundColor(ShareTone.second), axis: .vertical)
            .lineLimit(1...4)
            .shareType(.note)
            .foregroundColor(ShareTone.text)
            .tint(ShareTone.text)
            .padding(.horizontal, 16)
            .padding(.vertical, 11)
            .frame(minHeight: 44)
            .background(RoundedRectangle(cornerRadius: 22, style: .continuous).fill(ShareTone.items))
            .accessibilityLabel("Note")
    }

    private func places(_ grid: (places: [ShareSheetModel.Place], showsAllProjects: Bool)) -> some View {
        let columns = Array(repeating: GridItem(.flexible(), spacing: 8), count: sizeCategory.isAccessibilityCategory ? 1 : 2)
        return LazyVGrid(columns: columns, spacing: 8) {
            ForEach(grid.places) { lane($0) }
            if grid.showsAllProjects { allProjects }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Where to save")
    }

    /// A place's icon, centred in an 18 box: its picture (20 x 20, its corners the app's 22.5%) or its capsule (24 x 24,
    /// whole: with the clear space around it, the capsule itself is as tall as a picture), both in their own colours whether
    /// chosen or not; its glyph at 18, tinted; or its letter tile (20 x 20).
    private func placeIcon(_ place: ShareSheetModel.Place, chosen: Bool) -> some View {
        ZStack {
            if let picture = model.picture(of: place) {
                Image(uiImage: picture)
                    .renderingMode(.original)
                    .resizable()
                    .interpolation(.high)
                    .scaledToFill()
                    .frame(width: 20, height: 20)
                    .clipShape(RoundedRectangle(cornerRadius: 4.5, style: .continuous))
                    .accessibilityHidden(true)
            } else if let capsule = ShareArt.capsule(place.capsule) {
                Image(uiImage: capsule)
                    .renderingMode(.original)
                    .resizable()
                    .interpolation(.high)
                    .scaledToFit()
                    .frame(width: 24, height: 24)
                    .accessibilityHidden(true)
            } else if let glyph = place.glyph {
                ShareGlyph(asset: glyph, size: 18, color: chosen ? ShareTone.onStrong : ShareTone.second)
            } else {
                RoundedRectangle(cornerRadius: 4.5, style: .continuous)
                    .fill(chosen ? ShareTone.letterTileChosen : ShareTone.letterTile)
                    .frame(width: 20, height: 20)
                Text(place.letter)
                    .shareType(.letter)
                    .foregroundColor(chosen ? ShareTone.onStrong : ShareTone.text)
                    .accessibilityHidden(true)
            }
        }
        .frame(width: 18, height: 18)
    }

    private func lane(_ place: ShareSheetModel.Place) -> some View {
        let chosen = model.selected == place.destination
        return Button { model.choose(place.destination) } label: {
            HStack(spacing: 8) {
                placeIcon(place, chosen: chosen)
                Text(place.name)
                    .shareType(.place)
                    .foregroundColor(chosen ? ShareTone.onStrong : ShareTone.text)
                    .lineLimit(1)
                    .truncationMode(.tail)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 14)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 22, style: .continuous).fill(chosen ? ShareTone.strong : ShareTone.control))
            .contentShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
            // No tick and no change of weight: only the colours move, in 120 ms.
            .animation(.easeInOut(duration: 0.12), value: chosen)
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(place.name)
        .accessibilityAddTraits(chosen ? [.isButton, .isSelected] : .isButton)
    }

    /// The grid's last cell with seven or more places (section 13.C): the items tone, never the strong one; no count.
    private var allProjects: some View {
        Button { openList() } label: {
            HStack(spacing: 8) {
                ShareGlyph(asset: ShareArt.search, size: 18, color: ShareTone.second)
                Text("All projects")
                    .shareType(.place)
                    .foregroundColor(ShareTone.text)
                    .lineLimit(1)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 14)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 22, style: .continuous).fill(ShareTone.items))
            .contentShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
        }
        .buttonStyle(SharePressStyle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("All projects")
        .accessibilityAddTraits(.isButton)
        .accessibilityIdentifier("pill.share.all-projects")
    }

    // MARK: - The list (section 13.D to 13.I)

    /// To the list and back: the ground's top travels (240 / 200 ms, ease-out) while the content cross-fades. With
    /// Reduce Motion the ground does not travel; the content's own fade (`fade`) is the whole change.
    private func morph(duration: Double, _ change: () -> Void) {
        if reduceMotion { change() } else { withAnimation(.easeOut(duration: duration), change) }
    }

    private func openList() {
        announcedMatches = nil
        morph(duration: 0.24) { model.showingList = true }
    }

    private func closeList() {
        searchFocused = false
        announcedMatches = nil
        morph(duration: 0.2) { model.showingList = false }
    }

    private func pick(_ place: ShareSheetModel.Place) {
        searchFocused = false
        announcedMatches = nil
        morph(duration: 0.2) { model.pick(place) }
    }

    private var list: some View {
        let matches = model.matches
        return VStack(spacing: 0) {
            searchLine
            if matches.isEmpty {
                Text("No matches")
                    .shareType(.messageLine)
                    .foregroundColor(ShareTone.second)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 20)
                    .padding(.top, 28)
                Spacer(minLength: 0)
            } else {
                ScrollView(.vertical, showsIndicators: false) {
                    LazyVStack(spacing: 0) {
                        ForEach(matches) { row($0) }
                    }
                    .padding(.top, 12)
                    .padding(.bottom, 8)
                }
                .scrollDismissesKeyboard(.interactively)
            }
        }
        .frame(maxHeight: .infinity, alignment: .top)
        .onAppear {
            // Focus on Back, the keyboard down; the `fifty-search` capture raises it.
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
                backFocused = true
                if model.focusSearchOnOpen { searchFocused = true }
            }
        }
        .onChange(of: model.query) { _ in
            // Read out only when the count changes, not on every keystroke that leaves it as it was.
            let n = model.matches.count
            guard n != announcedMatches else { return }
            announcedMatches = n
            UIAccessibility.post(notification: .announcement, argument: Self.matchesSaid(n))
        }
    }

    private static func matchesSaid(_ n: Int) -> String {
        switch n {
        case 0: return NSLocalizedString("No matches", comment: "")
        case 1: return NSLocalizedString("1 project", comment: "")
        default: return Say.fill(NSLocalizedString("%@ projects", comment: ""), "\(n)")
        }
    }

    /// Back and the search field on one line, 44 tall, inside the 20 insets.
    private var searchLine: some View {
        HStack(spacing: 3) {
            Button { closeList() } label: {
                ZStack {
                    Circle().fill(ShareTone.control).frame(width: 30, height: 30)
                    ShareGlyph(asset: ShareArt.back, size: 16, color: ShareTone.second)
                }
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(SharePressStyle())
            // The circle sits at the 20 inset; its 44 target reaches past it (and 3 + 7 = 10 to the field).
            .padding(.leading, -7)
            .accessibilityLabel("Back")
            .accessibilityFocused($backFocused)
            HStack(spacing: 8) {
                ShareGlyph(asset: ShareArt.search, size: 18, color: ShareTone.second)
                TextField("", text: $model.query, prompt: Text(Say.fill(NSLocalizedString("Search %@ projects", comment: ""), "\(model.projects.count)")).foregroundColor(ShareTone.second))
                    .shareType(.note)
                    .foregroundColor(ShareTone.text)
                    .tint(ShareTone.text)
                    .focused($searchFocused)
                    .submitLabel(.search)
                    .autocorrectionDisabled()
                    .textInputAutocapitalization(.never)
                    .onSubmit {
                        // Exactly one match: it is chosen. Otherwise the keyboard goes down.
                        let matches = model.matches
                        if matches.count == 1, let only = matches.first { pick(only) } else { searchFocused = false }
                    }
                    .accessibilityLabel("Search projects")
                if !model.query.isEmpty {
                    Button {
                        model.query = ""
                        searchFocused = true
                    } label: {
                        ZStack {
                            Circle().fill(ShareTone.control).frame(width: 28, height: 28)
                            ShareGlyph(asset: ShareArt.clear, size: 12, color: ShareTone.second)
                        }
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(SharePressStyle())
                    // A 28 circle at the field's trailing end, its target 44.
                    .padding(.vertical, -8)
                    .padding(.horizontal, -8)
                    .accessibilityLabel("Clear")
                }
            }
            .padding(.leading, 14)
            .padding(.trailing, 8)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 22, style: .continuous).fill(ShareTone.items))
        }
        .padding(.horizontal, 20)
    }

    /// One project: 48 tall, its glyph on the 20 inset, the whole name. Held: a control capsule; chosen: a strong one,
    /// 6 from each edge of the sheet.
    private func row(_ place: ShareSheetModel.Place) -> some View {
        let chosen = model.selected == place.destination
        return Button { pick(place) } label: {
            HStack(spacing: 12) {
                placeIcon(place, chosen: chosen)
                Text(place.name)
                    .shareType(.row)
                    .foregroundColor(chosen ? ShareTone.onStrong : ShareTone.text)
                    .lineLimit(1)
                    .truncationMode(.tail)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 14)
            .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(ShareRowStyle(chosen: chosen))
        .padding(.horizontal, 6)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(place.name)
        .accessibilityAddTraits(chosen ? [.isButton, .isSelected] : .isButton)
    }

    // MARK: - Save

    private var saveButton: some View {
        let place = model.selectedName
        return Button { model.save() } label: {
            // On iPhone the sheet slides off at once: Save keeps its look (disabled) for those 220 ms. `Saving` is Android's.
            (Text(ShareInbox.saveLead).shareRun(.save, sizeCategory, ShareTone.onStrong)
                + Text(ShareInbox.placePart(place)).shareRun(.saveSecond, sizeCategory, ShareTone.onStrongSecond))
            .lineLimit(1)
            .truncationMode(.tail)
            .padding(.horizontal, 24)
            .frame(maxWidth: .infinity, minHeight: 56)
            .background(Capsule(style: .continuous).fill(ShareTone.strong))
            .contentShape(Capsule(style: .continuous))
        }
        .buttonStyle(SharePressStyle())
        .disabled(model.saving)
        .padding(.horizontal, 20)
        .accessibilityLabel(ShareInbox.saveTitle(place))
    }
}

/// A list row's capsule: the strong tone when chosen, the control tone while held, nothing at rest.
private struct ShareRowStyle: ButtonStyle {
    let chosen: Bool

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(
                RoundedRectangle(cornerRadius: 24, style: .continuous)
                    .fill(chosen ? ShareTone.strong : configuration.isPressed ? ShareTone.control : Color.clear)
            )
    }
}

/// The height of the sheet's content laid out whole.
private struct ShareContentHeight: PreferenceKey {
    static var defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = max(value, nextValue()) }
}

/// What the sheet ends on (section 2 and 3). A save: the Saved pill, `Draft saved in <place>`, opaque, its foot 10 above
/// the bottom safe area, on the app itself (no scrim); it goes by itself (`ShareViewController`) or on a tap anywhere.
/// Anything else: a message sheet (title, one line of what to do, the full Glossy Buddy, Close) over Pill's scrim; Close
/// or a tap on the scrim ends it.
struct ShareOutcomeView: View {
    let outcome: ShareInbox.Outcome
    /// The place a save went to.
    let place: String?
    let onClose: () -> Void

    @Environment(\.sizeCategory) private var sizeCategory
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var shown = false

    var body: some View {
        ZStack(alignment: .bottom) {
            // The Saved pill sits on the app as it is; a message has Pill's scrim behind it.
            (outcome == .saved ? Color.clear : ShareTone.scrim)
                .opacity(shown ? 1 : 0)
                .contentShape(Rectangle())
                .ignoresSafeArea()
                .onTapGesture(perform: onClose)
                .accessibilityHidden(true)
            if outcome == .saved { pill } else { message }
        }
        .onAppear {
            withAnimation(outcome == .saved || reduceMotion ? .easeOut(duration: 0.18) : .easeOut(duration: 0.22)) { shown = true }
        }
    }

    private var pill: some View {
        HStack(spacing: 10) {
            ShareBuddy(cut: .small, height: 24)
            Group {
                if let place, !place.isEmpty {
                    Text(ShareInbox.savedLead).shareRun(.saved, sizeCategory, ShareTone.text)
                        + Text(ShareInbox.placePart(place)).shareRun(.savedSecond, sizeCategory, ShareTone.second)
                } else {
                    Text(ShareInbox.savedLead).shareRun(.saved, sizeCategory, ShareTone.text)
                }
            }
            .lineLimit(1)
            .truncationMode(.tail)
        }
        .padding(.leading, 16)
        .padding(.trailing, 22)
        .frame(height: 52)
        .background(Capsule(style: .continuous).fill(ShareTone.savedPill).shareOverlayShadow().shareTightShadow())
        .padding(.horizontal, 20)
        .padding(.bottom, 10)
        .scaleEffect(shown || reduceMotion ? 1 : 0.96)
        .opacity(shown ? 1 : 0)
        .onTapGesture(perform: onClose)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(outcome.message(to: place))
        .accessibilityIdentifier("pill.share.saved")
    }

    private var message: some View {
        VStack(spacing: 0) {
            ShareGrabber()
            HStack(alignment: .center, spacing: 12) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(outcome.message)
                        .shareType(.messageTitle)
                        .foregroundColor(ShareTone.text)
                        .accessibilityAddTraits(.isHeader)
                    if let detail = outcome.detail {
                        Text(detail)
                            .shareType(.messageLine)
                            .foregroundColor(ShareTone.second)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityElement(children: .combine)
                ShareBuddy(cut: .full, height: 67.8)
                    .padding(.trailing, 24)
            }
            .padding(.leading, 20)
            .padding(.top, 20)
            Button(action: onClose) {
                Text("Close")
                    .shareType(.save)
                    .foregroundColor(ShareTone.onStrong)
                    .lineLimit(1)
                    .frame(maxWidth: .infinity, minHeight: 56)
                    .background(Capsule(style: .continuous).fill(ShareTone.strong))
                    .contentShape(Capsule(style: .continuous))
            }
            .buttonStyle(SharePressStyle())
            .padding(.horizontal, 20)
            .padding(.top, 24)
            .padding(.bottom, 8)
            .accessibilityLabel("Close")
        }
        .frame(maxWidth: 560)
        .background(ShareSheetGround())
        .offset(y: shown || reduceMotion ? 0 : 320)
        .opacity(reduceMotion && !shown ? 0 : 1)
        .accessibilityIdentifier("pill.share.message")
    }
}
#endif
