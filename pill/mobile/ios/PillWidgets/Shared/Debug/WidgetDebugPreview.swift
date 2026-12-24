// DEBUG builds only: `pill://debug-widgets-preview?theme=dark|light&state=busy|quiet|full|locked` opens a gallery of the real
// widget views (the same SwiftUI the extension draws) at the 393 x 852 pt iPhone's family sizes (small 158, medium
// 338 x 158, large 338 x 354, circular 72, rectangular 160 x 72), for screenshots on a
// simulator: Home Screen small, medium and large, Lock Screen circular, rectangular and inline, Quick capture for a
// project and for the Assistant. The link is caught by the app before the web app sees it; a Release build has none
// of this (the whole file is `#if DEBUG`).

#if DEBUG
import PillCore
import SwiftUI
import UIKit
import WidgetKit

enum WidgetDebugPreview {
    /// Opens the gallery when `url` is the preview link; true when it was (and so is not passed on).
    static func handle(_ url: URL) -> Bool {
        guard url.scheme?.lowercased() == "pill", url.host?.lowercased() == "debug-widgets-preview" else { return false }
        let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        func value(_ name: String) -> String? { items.first { $0.name == name }?.value?.lowercased() }
        let scheme: ColorScheme = value("theme") == "light" ? .light : .dark
        let state = value("state") ?? "busy"
        DispatchQueue.main.async { present(scheme: scheme, state: state) }
        return true
    }

    private static func present(scheme: ColorScheme, state: String) {
        guard #available(iOS 17.0, *) else { return }
        PillFont.registerBundled()
        let window = UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .flatMap(\.windows)
            .first { $0.isKeyWindow }
        guard var top = window?.rootViewController else { return }
        while let next = top.presentedViewController { top = next }
        let now = Date()
        let snapshot: WidgetSnapshot
        switch state {
        case "quiet": snapshot = WidgetFixtures.quiet(now)
        case "full": snapshot = WidgetFixtures.full(now)
        case "locked": snapshot = WidgetFixtures.locked(now)
        default: snapshot = WidgetFixtures.busy(now)
        }
        let host = UIHostingController(rootView: WidgetDebugGallery(snapshot: snapshot, now: now, scheme: scheme, state: state))
        host.modalPresentationStyle = .fullScreen
        host.overrideUserInterfaceStyle = scheme == .dark ? .dark : .light
        top.present(host, animated: false)
    }
}

@available(iOS 17.0, *)
private struct WidgetDebugGallery: View {
    let snapshot: WidgetSnapshot
    let now: Date
    let scheme: ColorScheme
    let state: String
    @Environment(\.dismiss) private var dismiss

    private func input(_ family: WidgetFamily, chosen: String? = nil, lock: Bool = false) -> WidgetInput {
        WidgetInput(snapshot: snapshot, now: now, family: family, rendering: lock ? .vibrant : .fullColor, scheme: lock ? .dark : scheme, chosenProject: chosen)
    }

    var body: some View {
        let palette = PillPalette.of(scheme, .fullColor)
        // The header sits under the status bar, and the gallery scrolls under the header, never behind either.
        VStack(spacing: 0) {
            HStack {
                Text("Widgets: \(scheme == .dark ? "Dark" : "Light"), \(state)\(snapshot.redacted && state != "locked" ? ", locked" : "")").font(.system(size: 13, weight: .semibold))
                Spacer()
                Button("Done") { dismiss() }.font(.system(size: 15, weight: .semibold))
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                section("Inbox") {
                    home(.systemSmall) { InboxWidgetView(input: input(.systemSmall)) }
                    home(.systemMedium) { InboxWidgetView(input: input(.systemMedium)) }
                    home(.systemLarge) { InboxWidgetView(input: input(.systemLarge)) }
                    lock(.accessoryCircular) { InboxWidgetView(input: input(.accessoryCircular, lock: true)) }
                    lock(.accessoryRectangular) { InboxWidgetView(input: input(.accessoryRectangular, lock: true)) }
                    lock(.accessoryInline) { InboxWidgetView(input: input(.accessoryInline, lock: true)) }
                }
                section("Running threads") {
                    home(.systemSmall) { RunningWidgetView(input: input(.systemSmall)) }
                    home(.systemMedium) { RunningWidgetView(input: input(.systemMedium)) }
                    home(.systemLarge) { RunningWidgetView(input: input(.systemLarge)) }
                    lock(.accessoryRectangular) { RunningWidgetView(input: input(.accessoryRectangular, lock: true)) }
                }
                section("Quick capture: project") {
                    home(.systemSmall) { CaptureWidgetView(input: input(.systemSmall)) }
                    home(.systemMedium) { CaptureWidgetView(input: input(.systemMedium)) }
                    lock(.accessoryCircular) { CaptureWidgetView(input: input(.accessoryCircular, lock: true)) }
                    lock(.accessoryRectangular) { CaptureWidgetView(input: input(.accessoryRectangular, lock: true)) }
                }
                section("Quick capture: Assistant") {
                    home(.systemSmall) { CaptureWidgetView(input: input(.systemSmall, chosen: CaptureDestination.assistantId)) }
                    home(.systemMedium) { CaptureWidgetView(input: input(.systemMedium, chosen: CaptureDestination.assistantId)) }
                    lock(.accessoryRectangular) { CaptureWidgetView(input: input(.accessoryRectangular, chosen: CaptureDestination.assistantId, lock: true)) }
                }
                section("Clear or tinted Home Screen") {
                    tinted { InboxWidgetView(input: WidgetInput(snapshot: snapshot, now: now, family: .systemSmall, rendering: .accented, scheme: .dark)) }
                    tinted { CaptureWidgetView(input: WidgetInput(snapshot: snapshot, now: now, family: .systemSmall, rendering: .accented, scheme: .dark)) }
                }
            }
            .padding(.horizontal, 14)
            .padding(.bottom, 14)
            }
            .clipped()
        }
        .foregroundStyle(palette.text)
        // A plain wallpaper between the two themes, so each widget's own edge shows.
        .background(Color(pillHex: 0x7E8079).ignoresSafeArea())
        .environment(\.colorScheme, scheme)
    }

    private func section<Content: View>(_ title: String, @ViewBuilder _ content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(title).font(.system(size: 12, weight: .semibold)).foregroundStyle(Color.white)
            content()
        }
    }

    private static func size(_ family: WidgetFamily) -> CGSize {
        switch family {
        case .systemSmall: return CGSize(width: 158, height: 158)
        case .systemMedium: return CGSize(width: 338, height: 158)
        case .systemLarge: return CGSize(width: 338, height: 354)
        case .accessoryCircular: return CGSize(width: 72, height: 72)
        case .accessoryRectangular: return CGSize(width: 160, height: 72)
        default: return CGSize(width: 234, height: 26)
        }
    }

    private func home<Content: View>(_ family: WidgetFamily, @ViewBuilder _ content: () -> Content) -> some View {
        let s = Self.size(family)
        return content()
            .frame(width: s.width, height: s.height)
            .background(PillPalette.of(scheme, .fullColor).ground)
            .clipShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
            .environment(\.colorScheme, scheme)
    }

    /// The Lock Screen's widgets, as the system draws them: white ink over a neutral dark ground (Pill's Ink, no tint:
    /// the widgets are white and black only).
    private func lock<Content: View>(_ family: WidgetFamily, @ViewBuilder _ content: () -> Content) -> some View {
        let s = Self.size(family)
        return content()
            .frame(width: s.width, height: s.height)
            .background {
                if family == .accessoryCircular { Circle().fill(Color.white.opacity(0.17)) }
            }
            .padding(8)
            .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Color(pillHex: 0x121311)))
            .foregroundStyle(Color.white)
            .environment(\.colorScheme, .dark)
    }

    private func tinted<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        content()
            .frame(width: 158, height: 158)
            .foregroundStyle(Color.white)
            .background(Color.white.opacity(0.12))
            .clipShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
            .environment(\.colorScheme, .dark)
    }
}
#endif
