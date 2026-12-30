import UIKit

// SwiftUI owns the window, and a scene delegate that implements
// scene(_:openURLContexts:) would take URL delivery away from App.swift's .onOpenURL.
// Per-scene UIKit APIs that SwiftUI does not surface live here.
class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    // On iPadOS 26+, default windowing controls float over WKWebView without contributing
    // to safeAreaInsets (ionic-team/capacitor#8172). `.minimal` puts them in the top
    // safe-area strip so `env(safe-area-inset-top)` clears them without opting out of Liquid Glass.
    @available(iOS 26.0, *)
    func preferredWindowingControlStyle(
        for windowScene: UIWindowScene
    ) -> UIWindowScene.WindowingControlStyle {
        .minimal
    }
}

#if DEBUG
import PillCore
import SwiftUI

/// Debug builds only, compiled out of Release:
/// `pill://debug-share-preview?theme=dark|light&state=several|one|saved|message|fifty|fifty-all|fifty-search|fifty-none|fifty-chosen|fifty-capsule|fifty-capsule-all`
/// presents the real share sheet (`ShareSheetView`) or its outcome (`ShareOutcomeView`) with the build spec's sample
/// (waves/active #41744 section 12; the `fifty` states #43189 section K), in the theme asked (Dark when none), over a
/// page standing in for the app shared from (the sheet draws its own scrim), for visual sign-off where a simulator cannot pair (Run Cloud cannot reach a private hub). Nothing is
/// kept, staged or sent, and the web app never hears of the link.
enum DebugSharePreview {
    static let host = "debug-share-preview"

    /// The states a capture is laid beside a board in.
    enum State: String {
        case several, one, saved, message
        case fifty, fiftyAll = "fifty-all", fiftySearch = "fifty-search", fiftyNone = "fifty-none", fiftyChosen = "fifty-chosen"
        case fiftyCapsule = "fifty-capsule", fiftyCapsuleAll = "fifty-capsule-all"

        var isFifty: Bool { rawValue.hasPrefix("fifty") }
    }

    /// True when the link was the preview's (and it is shown): it goes no further.
    static func handle(_ url: URL) -> Bool {
        guard url.scheme?.lowercased() == "pill", url.host?.lowercased() == host else { return false }
        let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let value = { (name: String) in query.first { $0.name == name }?.value?.lowercased() }
        let style: UIUserInterfaceStyle = value("theme") == "light" ? .light : .dark
        let state = value("state").flatMap(State.init(rawValue:)) ?? .several
        DispatchQueue.main.async { present(style, state) }
        return true
    }

    @MainActor
    private static func present(_ style: UIUserInterfaceStyle, _ state: State) {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let scene = scenes.first { $0.activationState == .foregroundActive } ?? scenes.first
        guard var top = scene?.windows.first(where: \.isKeyWindow)?.rootViewController ?? scene?.windows.first?.rootViewController else { return }
        while let next = top.presentedViewController { top = next }
        let preview = DebugSharePreviewController(style: style, state: state)
        // Over everything, the app's own screen (sign-in or not) hidden behind the stand-in page.
        preview.modalPresentationStyle = .overFullScreen
        preview.modalTransitionStyle = .crossDissolve
        preview.overrideUserInterfaceStyle = style
        top.present(preview, animated: true)
    }

    /// The sample places, one of every kind of icon: a capsule, the glyph `star`, a letter, and two pictures (`leaf` with
    /// nothing behind it).
    static var targets: ShareTargets {
        ShareTargets(
            assistantName: "Assistant",
            projects: [
                project("prj_preview_pill", "Pill", "capsule_moss"),
                project("prj_preview_design", "Design System", "star"),
                project("prj_preview_mobile", "Mobile", nil),
                project("prj_preview_website", "Website", "picture_dusk"),
                project("prj_preview_research", "Research", "picture_leaf"),
            ],
            updatedAt: 0
        )
    }

    /// The fifty projects of #43189 section K, in the app's order, with their icons: a glyph, a capsule, a sample picture
    /// (`picture_` and one of `pictures`), or none, a letter.
    static let fiftyNames: [(String, String?)] = [
        ("Pill", "capsule_moss"), ("Design System", "star"), ("Mobile", nil), ("Billing Engine", "picture_orbit"),
        ("Observability & Incident Response", "bolt"), ("API", "capsule_cobalt"), ("Docs", "book"),
        ("Website", "picture_dusk"), ("Growth", "capsule_butter"), ("Support", "picture_tiles"),
        ("Infrastructure", "server"), ("Security", "capsule_ink"), ("Finance", "bag"), ("Legal", nil),
        ("Research", "picture_leaf"), ("Hiring", "capsule_lilac"), ("Brand", "picture_peak"), ("Partners", nil),
        ("Data Platform", "capsule_porcelain"), ("Analytics", "chart"), ("Onboarding", nil),
        ("Payments", "capsule_plum"), ("Discovery", nil), ("Notifications", "picture_wave"), ("Localization", nil),
        ("Accessibility", "capsule_celadon"), ("Performance", nil), ("Release Train", "flag"), ("QA Lab", nil),
        ("Customer Stories", "heart"), ("Sales Ops", nil), ("People Ops", nil), ("Investor Updates", nil),
        ("Compliance", nil), ("Vendor Review", nil), ("Office Move", "box"), ("Newsletter", nil),
        ("Zebra Ops", "picture_dusk"), ("Field Notes", "picture_tiles"), ("Personal Finance", nil),
        ("Tax Returns", nil), ("House Renovation", "house"), ("Travel", "mountain"), ("Reading List", nil),
        ("Side Projects", nil), ("Archive", nil), ("Experiments", nil), ("Playground", nil),
        ("Conference Talks", "calendar"), ("Everything Else", nil),
    ]

    static var fiftyTargets: ShareTargets {
        ShareTargets(
            assistantName: "Assistant",
            projects: fiftyNames.enumerated().map { i, p in project("prj_fifty_\(i)", p.0, p.1) },
            updatedAt: 0
        )
    }

    /// The sample pictures, each drawn here and named by a made-up hash that ends in its place in this list.
    static let pictures = ["dusk", "orbit", "tiles", "leaf", "peak", "wave"]

    private static func project(_ id: String, _ name: String, _ icon: String?) -> ShareTargets.Project {
        guard let icon, icon.hasPrefix("picture_"), let i = pictures.firstIndex(of: String(icon.dropFirst("picture_".count))) else {
            return ShareTargets.Project(id: id, name: name, glyph: icon)
        }
        return ShareTargets.Project(id: id, name: name, picture: "sha256:" + String(repeating: "0", count: 63) + "\(i)")
    }

    /// A sample picture by its made-up hash, 80 a side as the web app sends one.
    static func picture(_ at: String) -> UIImage? {
        guard let i = at.last?.wholeNumberValue, pictures.indices.contains(i) else { return nil }
        if pictures[i] == "dusk" { return samplePhoto(side: 80) }
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = false
        return UIGraphicsImageRenderer(size: CGSize(width: 80, height: 80), format: format).image { ctx in
            let cg = ctx.cgContext
            let fill = { (hex: UInt32) in
                cg.setFillColor(red: CGFloat((hex >> 16) & 0xFF) / 255, green: CGFloat((hex >> 8) & 0xFF) / 255, blue: CGFloat(hex & 0xFF) / 255, alpha: 1)
            }
            let rect = { (hex: UInt32, x: CGFloat, y: CGFloat, w: CGFloat, h: CGFloat) in
                fill(hex)
                cg.fill(CGRect(x: x, y: y, width: w, height: h))
            }
            let disc = { (hex: UInt32, x: CGFloat, y: CGFloat, r: CGFloat) in
                fill(hex)
                cg.fillEllipse(in: CGRect(x: x - r, y: y - r, width: 2 * r, height: 2 * r))
            }
            let shape = { (hex: UInt32, points: [CGPoint]) in
                fill(hex)
                cg.addLines(between: points)
                cg.closePath()
                cg.fillPath()
            }
            switch pictures[i] {
            case "orbit":
                rect(0x24409E, 0, 0, 80, 80)
                disc(0xF2F5FF, 40, 40, 25)
                disc(0x24409E, 40, 40, 17)
                disc(0x8FD0FF, 58, 22, 9)
            case "tiles":
                rect(0x2B9C8A, 0, 0, 40, 40)
                rect(0xF0C75E, 40, 0, 40, 40)
                rect(0x34325E, 0, 40, 40, 40)
                rect(0xD9607A, 40, 40, 40, 40)
            case "leaf":
                // Nothing behind it: the lane shows around it.
                disc(0x3FA66B, 30, 46, 26)
                disc(0x8FD18A, 54, 30, 20)
            case "peak":
                rect(0xDCE9F2, 0, 0, 80, 80)
                shape(0x5B7C99, [CGPoint(x: 2, y: 80), CGPoint(x: 34, y: 22), CGPoint(x: 66, y: 80)])
                shape(0x2E4A62, [CGPoint(x: 34, y: 80), CGPoint(x: 58, y: 40), CGPoint(x: 82, y: 80)])
            default:
                rect(0x7A4FC2, 0, 0, 80, 80)
                disc(0xB89AF0, 20, 74, 34)
                disc(0xE6DAFF, 66, 82, 32)
            }
        }
    }

    /// The project chosen: Zebra Ops, a picture, for `fifty-chosen`; Security, the ink capsule, the hardest to see on the
    /// strong tone, for `fifty-capsule` (the grid) and `fifty-capsule-all` (the list).
    static func chosen(in state: State) -> ShareTargets.Project? {
        switch state {
        case .fiftyChosen: return fiftyTargets.projects.first { $0.name == "Zebra Ops" }
        case .fiftyCapsule, .fiftyCapsuleAll: return fiftyTargets.projects.first { $0.name == "Security" }
        default: return nil
        }
    }

    /// `several`: the dusk photo, the report, and pill.dev with no title.
    static var severalWords: PendingShare { PendingShare(url: "https://pill.dev") }
    static var severalFiles: [ShareAttachment] {
        [
            ShareAttachment(file: SharedFile(id: "0f8fad5b-d9cb-469f-a165-70867728950e", name: "IMG_2041.HEIC", mime: "image/heic", size: 2_516_582), kind: .image, thumbnail: samplePhoto()),
            ShareAttachment(file: SharedFile(id: "7c9e6679-7425-40de-944b-e07fc1f90ae7", name: "Quarterly-Report.pdf", mime: "application/pdf", size: 1_258_291), kind: .pdf, thumbnail: nil),
        ]
    }

    /// `one`: a link with a two-line title.
    static var oneWords: PendingShare {
        PendingShare(title: "Blue hour on the ridge: a field guide to shooting after sunset", url: "https://ridgeline.example/blue-hour")
    }

    static let design = ShareDestination.project(id: "prj_preview_design", name: "Design System")

    /// A crisp sample photo, drawn here (no asset): a dusk sky over two hills.
    static func samplePhoto(side: CGFloat = 192) -> UIImage {
        let size = CGSize(width: side, height: side)
        return UIGraphicsImageRenderer(size: size).image { ctx in
            let cg = ctx.cgContext
            let colors = [UIColor(red: 0.98, green: 0.62, blue: 0.38, alpha: 1).cgColor, UIColor(red: 0.36, green: 0.30, blue: 0.62, alpha: 1).cgColor] as CFArray
            if let sky = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: colors, locations: [0, 1]) {
                cg.drawLinearGradient(sky, start: CGPoint(x: 0, y: size.height), end: .zero, options: [])
            }
            UIColor(red: 1, green: 0.93, blue: 0.75, alpha: 1).setFill()
            cg.fillEllipse(in: CGRect(x: side * 0.58, y: side * 0.22, width: side * 0.2, height: side * 0.2))
            UIColor(red: 0.16, green: 0.20, blue: 0.24, alpha: 1).setFill()
            cg.fillEllipse(in: CGRect(x: -side * 0.3, y: side * 0.62, width: side * 1.1, height: side * 0.8))
            UIColor(red: 0.10, green: 0.13, blue: 0.16, alpha: 1).setFill()
            cg.fillEllipse(in: CGRect(x: side * 0.35, y: side * 0.7, width: side * 1.0, height: side * 0.7))
        }
    }
}

/// The app shared from, as a capture shows it behind the share sheet: a plain article page in system greys, so nothing
/// of Pill's own screen shows through. The sheet and the message draw Pill's scrim over it; the Saved pill sits on it.
struct DebugHostPage: View {
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let dark = scheme == .dark
        let page = dark ? Color(white: 0.11) : Color(white: 0.98)
        let ink = dark ? Color(white: 0.30) : Color(white: 0.84)
        let faint = dark ? Color(white: 0.20) : Color(white: 0.91)
        ZStack {
            page.ignoresSafeArea()
            VStack(alignment: .leading, spacing: 14) {
                Capsule().fill(faint).frame(height: 36)
                Image(uiImage: DebugSharePreview.samplePhoto(side: 480))
                    .resizable()
                    .scaledToFill()
                    .frame(height: 200)
                    .frame(maxWidth: .infinity)
                    .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                RoundedRectangle(cornerRadius: 4).fill(ink).frame(height: 22).padding(.trailing, 40)
                RoundedRectangle(cornerRadius: 4).fill(ink).frame(height: 22).padding(.trailing, 120)
                ForEach(0..<9, id: \.self) { i in
                    RoundedRectangle(cornerRadius: 3).fill(faint).frame(height: 12).padding(.trailing, i % 3 == 2 ? 90 : 0)
                }
                Spacer()
            }
            .padding(.horizontal, 20)
            .padding(.top, 8)
        }
        .accessibilityHidden(true)
    }
}

/// The preview: the stand-in page, then the real sheet over the sample, or straight to the Saved pill or a message.
final class DebugSharePreviewController: UIViewController {
    private let style: UIUserInterfaceStyle
    private let state: DebugSharePreview.State
    private var front: UIViewController?
    private var sheetModel: ShareSheetModel?

    init(style: UIUserInterfaceStyle, state: DebugSharePreview.State) {
        self.style = style
        self.state = state
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("not used") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .clear
        place(UIHostingController(rootView: DebugHostPage()))
        switch state {
        case .several:
            showSheet(ShareSheetModel(
                words: DebugSharePreview.severalWords,
                files: DebugSharePreview.severalFiles,
                skipped: 0,
                filesUnavailable: false,
                targets: DebugSharePreview.targets,
                readPicture: DebugSharePreview.picture
            ))
        case .one:
            let model = ShareSheetModel(
                words: DebugSharePreview.oneWords,
                files: [],
                skipped: 0,
                filesUnavailable: false,
                targets: DebugSharePreview.targets,
                selected: DebugSharePreview.design,
                readPicture: DebugSharePreview.picture
            )
            model.note = "Mood reference for the dark theme."
            showSheet(model)
        case .saved:
            showOutcome(.saved, place: "Design System", goesAway: false)
        case .message:
            showOutcome(.notPaired, place: nil, goesAway: false)
        case .fifty, .fiftyAll, .fiftySearch, .fiftyNone, .fiftyChosen, .fiftyCapsule, .fiftyCapsuleAll:
            // The `one` link, no recents; the Assistant chosen, or a project chosen from the list.
            let chosen = DebugSharePreview.chosen(in: state)
            let model = ShareSheetModel(
                words: DebugSharePreview.oneWords,
                files: [],
                skipped: 0,
                filesUnavailable: false,
                targets: DebugSharePreview.fiftyTargets,
                selected: chosen.map { .project(id: $0.id, name: $0.name) } ?? .assistant,
                picked: chosen?.id,
                readPicture: DebugSharePreview.picture
            )
            if chosen != nil { model.note = "Mood reference for the dark theme." }
            model.showingList = [.fiftyAll, .fiftySearch, .fiftyNone, .fiftyCapsuleAll].contains(state)
            if state == .fiftySearch {
                model.query = "ops"
                model.focusSearchOnOpen = true
            }
            if state == .fiftyNone { model.query = "zzz" }
            showSheet(model)
        }
    }

    /// One layer over the whole screen.
    @discardableResult
    private func place(_ host: UIViewController) -> UIViewController {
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
        return host
    }

    private func showSheet(_ model: ShareSheetModel) {
        sheetModel = model
        model.onCancel = { [weak self] in self?.dismiss(animated: true) }
        model.onSave = { [weak self] destination, _ in self?.saved(to: model.name(of: destination)) }
        front = place(UIHostingController(rootView: ShareSheetView(model: model)))
    }

    /// As the extension does: the sheet slides off and the scrim fades, then `Draft saved in <place>` shows a moment,
    /// or until a tap.
    private func saved(to place: String) {
        guard let sheet = front, let model = sheetModel else { return }
        withAnimation(.easeIn(duration: 0.22)) { model.leaving = true }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.22) {
            sheet.willMove(toParent: nil)
            sheet.view.removeFromSuperview()
            sheet.removeFromParent()
            self.showOutcome(.saved, place: place, goesAway: true)
        }
    }

    /// `goesAway`: after a moment, as the extension's pill (not for the `saved` state's capture, which waits for a tap).
    private func showOutcome(_ outcome: ShareInbox.Outcome, place: String?, goesAway: Bool) {
        var closed = false
        let close = { [weak self] in
            guard !closed else { return }
            closed = true
            self?.dismiss(animated: true)
        }
        front = self.place(UIHostingController(rootView: ShareOutcomeView(outcome: outcome, place: place, onClose: close)))
        guard goesAway else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + (UIAccessibility.isVoiceOverRunning ? 3 : 1.4)) { close() }
    }
}
#endif
