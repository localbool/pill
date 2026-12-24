// Pill's widgets (Wave N7b, wiki `ux/widgets`): Inbox, Running threads and Quick capture. They read the snapshot the
// app writes to the App Group (`widgetsSync`) and never reach the hub themselves; a tap only opens the app.
//
// Timelines: while threads run or asks wait, one entry a minute for the next hour, so `12m` and `3h` stay true with no
// wake-up; otherwise one entry until the app writes again (it reloads every timeline when it does).

import AppIntents
import PillCore
import SwiftUI
import WidgetKit

@main
struct PillWidgetsBundle: WidgetBundle {
    init() {
        // Read once the bundle loads: the font registered through Info.plist is looked up by family.
        _ = PillFont.font(12, 500)
    }

    var body: some Widget {
        InboxWidget()
        RunningThreadsWidget()
        QuickCaptureWidget()
    }
}

// MARK: - Entries and timelines

struct SnapshotEntry: TimelineEntry {
    let date: Date
    let snapshot: WidgetSnapshot
}

/// A snapshot that could not be read (before the first unlock) is tried again this much later, never given up on.
private let retry: TimeInterval = 15 * 60

private func minute(_ date: Date) -> Date {
    Date(timeIntervalSince1970: (date.timeIntervalSince1970 / 60).rounded(.down) * 60)
}

/// The entries for a snapshot: a minute apart for an hour while anything shows an age or a running time.
private func entries(for snapshot: WidgetSnapshot, now: Date) -> Timeline<SnapshotEntry> {
    let live = !snapshot.isQuietRunning || !snapshot.inbox.asks.isEmpty
    guard live else { return Timeline(entries: [SnapshotEntry(date: now, snapshot: snapshot)], policy: .never) }
    let start = minute(now)
    var list = [SnapshotEntry(date: now, snapshot: snapshot)]
    for i in 1...60 { list.append(SnapshotEntry(date: start.addingTimeInterval(Double(i) * 60), snapshot: snapshot)) }
    return Timeline(entries: list, policy: .atEnd)
}

/// The gallery's preview shows a busy widget until the app has written something to show.
private func galleryOrReal(_ isPreview: Bool, now: Date) -> WidgetSnapshot {
    let real = WidgetStore.load()
    if isPreview, real.isQuietInbox, real.isQuietRunning { return WidgetFixtures.busy(now) }
    return real
}

struct SnapshotProvider: TimelineProvider {
    func placeholder(in context: Context) -> SnapshotEntry {
        SnapshotEntry(date: Date(), snapshot: WidgetFixtures.busy(Date()))
    }

    func getSnapshot(in context: Context, completion: @escaping (SnapshotEntry) -> Void) {
        let now = Date()
        completion(SnapshotEntry(date: now, snapshot: galleryOrReal(context.isPreview, now: now)))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<SnapshotEntry>) -> Void) {
        let now = Date()
        guard let snapshot = WidgetStore.read() else {
            completion(Timeline(entries: [SnapshotEntry(date: now, snapshot: .empty)], policy: .after(now.addingTimeInterval(retry))))
            return
        }
        completion(entries(for: snapshot, now: now))
    }
}

struct CaptureEntry: TimelineEntry {
    let date: Date
    let snapshot: WidgetSnapshot
    let chosen: String?
}

struct CaptureProvider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> CaptureEntry {
        CaptureEntry(date: Date(), snapshot: WidgetFixtures.busy(Date()), chosen: nil)
    }

    func snapshot(for configuration: PillWidgetConfigIntent, in context: Context) async -> CaptureEntry {
        let now = Date()
        return CaptureEntry(date: now, snapshot: galleryOrReal(context.isPreview, now: now), chosen: configuration.project?.id)
    }

    func timeline(for configuration: PillWidgetConfigIntent, in context: Context) async -> Timeline<CaptureEntry> {
        let now = Date()
        let snapshot = WidgetStore.read()
        let entry = CaptureEntry(date: now, snapshot: snapshot ?? .empty, chosen: configuration.project?.id)
        return Timeline(entries: [entry], policy: snapshot == nil ? .after(now.addingTimeInterval(retry)) : .never)
    }
}

// MARK: - The container

extension PillRendering {
    init(_ mode: WidgetRenderingMode) {
        if mode == .accented {
            self = .accented
        } else if mode == .vibrant {
            self = .vibrant
        } else {
            self = .fullColor
        }
    }
}

/// The widget's ground: Pill's Dark or Light on the Home Screen, the system's own on the Lock Screen.
private struct PillContainer: ViewModifier {
    let input: WidgetInput

    func body(content: Content) -> some View {
        content.containerBackground(for: .widget) {
            switch input.family {
            case .accessoryCircular: AccessoryWidgetBackground()
            case .accessoryRectangular, .accessoryInline: Color.clear
            default: input.palette.ground
            }
        }
    }
}

private struct EntryView<Content: View>: View {
    let snapshot: WidgetSnapshot
    let date: Date
    var chosen: String? = nil
    let draw: (WidgetInput) -> Content

    @Environment(\.widgetFamily) private var family
    @Environment(\.widgetRenderingMode) private var mode
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let input = WidgetInput(snapshot: snapshot, now: date, family: family, rendering: PillRendering(mode), scheme: scheme, chosenProject: chosen)
        draw(input).modifier(PillContainer(input: input))
    }
}

// MARK: - The widgets

struct InboxWidget: Widget {
    let kind = "dev.pill.widgets.inbox"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: SnapshotProvider()) { entry in
            EntryView(snapshot: entry.snapshot, date: entry.date) { InboxWidgetView(input: $0) }
        }
        .configurationDisplayName("Inbox")
        .description("Asks waiting on you, and the one on top.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .accessoryCircular, .accessoryRectangular, .accessoryInline])
        .contentMarginsDisabled()
    }
}

struct RunningThreadsWidget: Widget {
    let kind = "dev.pill.widgets.running"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: SnapshotProvider()) { entry in
            EntryView(snapshot: entry.snapshot, date: entry.date) { RunningWidgetView(input: $0) }
        }
        .configurationDisplayName("Running threads")
        .description("Threads at work across your projects.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .accessoryRectangular])
        .contentMarginsDisabled()
    }
}

struct QuickCaptureWidget: Widget {
    let kind = "dev.pill.widgets.capture"

    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: kind, intent: PillWidgetConfigIntent.self, provider: CaptureProvider()) { entry in
            EntryView(snapshot: entry.snapshot, date: entry.date, chosen: entry.chosen) { CaptureWidgetView(input: $0) }
        }
        .configurationDisplayName("Quick capture")
        .description("Speak or type a new thread in a project you choose.")
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryCircular, .accessoryRectangular])
        .contentMarginsDisabled()
    }
}
