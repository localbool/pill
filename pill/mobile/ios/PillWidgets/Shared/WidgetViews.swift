// The three widgets as drawn (wiki `ux/widgets` §4): Inbox, Running threads and Quick capture, on the Home Screen
// (small, medium, large) and the Lock Screen (circular, rectangular, inline). Pure views of a snapshot and a moment:
// the widget extension wraps them in its container background, and the app's DEBUG preview draws the same views.
// 16 inset everywhere; the count top leading; content on the bottom margin; 10 between head items.
//
// Lines are laid out at their real height: Instrument Sans draws a line 1.22 x its size. A count sits in a box as tall
// as its size (the mock's line-height 1), its figures overhanging the empty ascender and descender, never its ink.
// With the App lock on (`redacted`), every title and name is a bar in the locked look; counts and states stay.

import AppIntents
import PillCore
import SwiftUI
import WidgetKit

/// What a widget is drawn from.
struct WidgetInput {
    let snapshot: WidgetSnapshot
    let now: Date
    let family: WidgetFamily
    let rendering: PillRendering
    let scheme: ColorScheme
    /// Quick capture's own Project setting (a project id, or `assistant`); nil when unset.
    var chosenProject: String? = nil

    var palette: PillPalette { .of(scheme, rendering) }
    var nowMs: Double { now.timeIntervalSince1970 * 1000 }
    var destination: CaptureDestination { snapshot.captureDestination(chosen: chosenProject) }
    var redacted: Bool { snapshot.redacted }
    /// Quick capture's destination as shown: `Pill` while the App lock hides names.
    var destinationName: String { redacted ? "Pill" : destination.name }

    func ago(_ ms: Double) -> String {
        WidgetShortAgo.string(at: ms, now: nowMs)
    }
}

/// The widgets' own words, in the phone's language.
private enum Word {
    static var waiting: String { NSLocalizedString("waiting", comment: "Beside a count of Asks") }
    static var running: String { NSLocalizedString("running", comment: "Beside a count of threads") }
    static var notices: String { NSLocalizedString("Notices", comment: "") }
    static var queued: String { NSLocalizedString("Queued", comment: "Before a count of threads") }
    static var blocking: String { NSLocalizedString("Blocking", comment: "An Ask work waits on") }
    static var nonBlocking: String { NSLocalizedString("Non-blocking", comment: "Asks no work waits on") }
    static var home: String { NSLocalizedString("Home", comment: "") }
    static var dictate: String { NSLocalizedString("Dictate", comment: "") }
    static var type: String { NSLocalizedString("Type", comment: "Starts a thread by typing") }

    /// The Lock Screen's line for Asks: `4 waiting`, or `All clear`.
    static func asks(_ s: WidgetSnapshot) -> String {
        s.isQuietInbox ? NSLocalizedString("All clear", comment: "No Asks") : Say.fill(NSLocalizedString("%@ waiting", comment: "Asks"), WidgetCount.text(s.inbox.waitingCount))
    }

    /// The Lock Screen's line for threads: `7 running`, or `All quiet`.
    static func threads(_ s: WidgetSnapshot) -> String {
        s.isQuietRunning ? NSLocalizedString("All quiet", comment: "No threads running") : Say.fill(NSLocalizedString("%@ running", comment: "Threads"), WidgetCount.text(s.running.runningCount))
    }
}

private func url(_ link: String?) -> URL {
    URL(string: link ?? WidgetLink.home) ?? URL(string: "pill://home")!
}

/// The bars on the Lock Screen, in the system's ink.
private let lockBar = Color.white.opacity(0.35)

// MARK: - Pieces

@available(iOS 17.0, *)
struct CornerMark: View {
    let rendering: PillRendering

    var body: some View {
        Group {
            if rendering == .fullColor {
                Image("BuddySmall").resizable().scaledToFit()
            } else {
                Image("BuddyMono").renderingMode(.template).resizable().scaledToFit()
            }
        }
        .frame(width: PillMetrics.cornerMark.width, height: PillMetrics.cornerMark.height)
        .accessibilityHidden(true)
    }
}

/// The whole Glossy Buddy: a quiet Inbox's, bottom trailing.
@available(iOS 17.0, *)
struct FullBuddy: View {
    let height: CGFloat
    let rendering: PillRendering

    var body: some View {
        Group {
            if rendering == .fullColor {
                Image("BuddyFull").resizable().scaledToFit()
            } else {
                Image("BuddyMono").renderingMode(.template).resizable().scaledToFit()
            }
        }
        .frame(width: height * 330 / 466, height: height)
        .accessibilityHidden(true)
    }
}

/// A count, sized for its digits, in a box as tall as its size; a zero in the second ink.
@available(iOS 17.0, *)
struct CountText: View {
    let count: Int
    let size: CGFloat
    let palette: PillPalette

    var body: some View {
        Text(WidgetCount.text(count))
            .pillType(size, 600, tracking: -0.035)
            .foregroundStyle(count == 0 ? palette.second : palette.text)
            .lineLimit(1)
            .fixedSize()
            .frame(height: size)
    }
}

/// The locked look for a word: a rounded bar the height of its capitals, a share of the line's width.
@available(iOS 17.0, *)
struct LockedBar: View {
    let size: CGFloat
    var fraction: CGFloat = 0.7
    let color: Color

    var body: some View {
        GeometryReader { g in
            Capsule()
                .fill(color)
                .frame(width: max(8, g.size.width * fraction), height: max(4, PillFont.capHeight(size)))
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        }
        .frame(height: PillFont.line(size))
        .accessibilityHidden(true)
    }
}

/// A title or name: its words, or with the App lock on, one bar a line (two at most).
@available(iOS 17.0, *)
struct SlotText: View {
    let text: String
    let size: CGFloat
    let weight: Int
    var tracking: CGFloat = 0
    var line: CGFloat? = nil
    let color: Color
    var lines: Int = 1
    var fraction: CGFloat = 0.7
    let redacted: Bool
    let bar: Color

    var body: some View {
        if redacted {
            VStack(alignment: .leading, spacing: max(0, (line ?? 0) - PillFont.line(size))) {
                LockedBar(size: size, fraction: lines > 1 ? 0.92 : fraction, color: bar)
                if lines > 1 { LockedBar(size: size, fraction: 0.55, color: bar) }
            }
        } else {
            Text(text)
                .pillType(size, weight, tracking: tracking, line: line)
                .foregroundStyle(color)
                .lineLimit(lines)
                .privacySensitive()
        }
    }
}

/// A project's icon: its glyph, else the first letter of its name; a blank tile with the App lock on.
@available(iOS 17.0, *)
struct ProjectGlyph: View {
    let icon: String?
    let name: String?
    let size: CGFloat
    let color: Color
    var redacted = false
    var bar: Color = .clear

    var body: some View {
        Group {
            if redacted {
                RoundedRectangle(cornerRadius: size * 0.28, style: .continuous).fill(bar)
            } else if let asset = WidgetWords.glyphAsset(icon) {
                Image(asset).renderingMode(.template).resizable().scaledToFit()
            } else {
                Text(WidgetWords.initial(name)).pillType(size * 0.78, 600).lineLimit(1).minimumScaleFactor(0.5)
            }
        }
        .frame(width: size, height: size)
        .foregroundStyle(color)
        .accessibilityHidden(true)
    }
}

/// `Notices 4`, `Queued 2`: a label in the second ink, its value in the text's (a zero stays second).
@available(iOS 17.0, *)
struct Token: View {
    let label: String
    let value: Int
    let palette: PillPalette

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 4) {
            Text(label).pillType(12, 500, line: 16).foregroundStyle(palette.second)
            Text(WidgetCount.text(value)).pillType(12, 600, line: 16).foregroundStyle(value == 0 ? palette.second : palette.text)
        }
        .lineLimit(1)
        .fixedSize()
    }
}

@available(iOS 17.0, *)
struct Chip: View {
    let text: String
    let palette: PillPalette

    var body: some View {
        Text(text)
            .pillType(12, 500)
            .foregroundStyle(palette.text)
            .lineLimit(1)
            .padding(.horizontal, 10)
            .frame(height: 24)
            .background(Capsule().fill(palette.lane))
    }
}

/// `project, role`: the project shortens first, the role stays whole. A bar with the App lock on.
@available(iOS 17.0, *)
struct MetaLine: View {
    let project: String?
    let role: String?
    let size: CGFloat
    let weight: Int
    let color: Color
    var redacted = false
    var bar: Color = .clear

    var body: some View {
        let p = project?.trimmingCharacters(in: .whitespaces) ?? ""
        let r = role?.trimmingCharacters(in: .whitespaces) ?? ""
        // The mark stays with the project, any space after it with the role.
        let mark = Say.separator.trimmingCharacters(in: .whitespaces)
        let space = Say.separator.hasSuffix(" ") ? " " : ""
        if redacted {
            LockedBar(size: size, fraction: 0.45, color: bar)
        } else {
            HStack(spacing: 0) {
                if !p.isEmpty {
                    Text(r.isEmpty ? p : p + mark).lineLimit(1).truncationMode(.tail).privacySensitive()
                }
                if !r.isEmpty {
                    Text(p.isEmpty ? r : space + r).lineLimit(1).fixedSize().layoutPriority(1).privacySensitive()
                }
            }
            .pillType(size, weight)
            .foregroundStyle(color)
        }
    }
}

/// The count's word beside or under it.
@available(iOS 17.0, *)
struct CountWord: View {
    let text: String
    let palette: PillPalette

    var body: some View {
        Text(text).pillType(13, 500, line: 16).foregroundStyle(palette.second).lineLimit(1).fixedSize()
    }
}

/// A Large's head on one baseline: the count and its word 9 apart, the token, then the mark top trailing.
@available(iOS 17.0, *)
struct LargeHead: View {
    let count: Int
    let word: String
    let token: String
    let tokenValue: Int
    let link: String
    let mark: Bool
    let input: WidgetInput

    var body: some View {
        let p = input.palette
        HStack(alignment: .top, spacing: PillMetrics.headGap) {
            HStack(alignment: .firstTextBaseline, spacing: PillMetrics.headGap) {
                Link(destination: url(link)) {
                    HStack(alignment: .firstTextBaseline, spacing: 9) {
                        CountText(count: count, size: WidgetCount.size(.large, count), palette: p)
                        CountWord(text: word, palette: p)
                    }
                }
                Spacer(minLength: 0)
                Token(label: token, value: tokenValue, palette: p)
            }
            if mark { CornerMark(rendering: input.rendering) }
        }
        .frame(height: WidgetCount.size(.large, count), alignment: .top)
    }
}

/// A Small's mark is left out when its count has three digits.
private func smallMarkShown(_ count: Int) -> Bool {
    WidgetCount.text(count).count < 3
}

// MARK: - Inbox

@available(iOS 17.0, *)
struct InboxWidgetView: View {
    let input: WidgetInput

    var body: some View {
        switch input.family {
        case .systemMedium: InboxMedium(input: input)
        case .systemLarge, .systemExtraLarge: InboxLarge(input: input)
        case .accessoryCircular: InboxCircular(input: input)
        case .accessoryRectangular: InboxRectangular(input: input)
        case .accessoryInline: InboxInline(input: input)
        default: InboxSmall(input: input)
        }
    }
}

private func askLink(_ a: WidgetSnapshot.Ask) -> String? {
    WidgetLink.ask(a.id, project: a.projectId)
}

@available(iOS 17.0, *)
struct InboxSmall: View {
    let input: WidgetInput

    var body: some View {
        let s = input.snapshot
        let p = input.palette
        let n = s.inbox.waitingCount
        let quiet = s.isQuietInbox
        let top = s.inbox.asks.first
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .top, spacing: PillMetrics.headGap) {
                HStack(alignment: .firstTextBaseline, spacing: 7) {
                    CountText(count: n, size: WidgetCount.size(.small, n), palette: p)
                    CountWord(text: Word.waiting, palette: p)
                }
                Spacer(minLength: 0)
                if !quiet, smallMarkShown(n) { CornerMark(rendering: input.rendering) }
            }
            Spacer(minLength: 0)
            if quiet {
                HStack { Spacer(minLength: 0); FullBuddy(height: 68, rendering: input.rendering) }
            } else if let a = top {
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 5) {
                        ProjectGlyph(icon: a.projectIcon, name: a.projectName, size: 14, color: p.second, redacted: input.redacted, bar: p.barOnGround)
                        SlotText(text: a.projectName ?? Word.home, size: 12, weight: 500, line: 16, color: p.second, fraction: 0.6, redacted: input.redacted, bar: p.barOnGround)
                        Spacer(minLength: 4)
                        Text(input.ago(a.raisedAt)).pillType(12, 500, line: 16).foregroundStyle(p.second).lineLimit(1).fixedSize()
                    }
                    SlotText(text: a.title, size: 14, weight: 600, tracking: -0.006, line: 18, color: p.text, lines: 3, redacted: input.redacted, bar: p.barOnGround)
                }
            }
        }
        .padding(PillMetrics.inset)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .widgetURL(url(top.flatMap(askLink) ?? WidgetLink.inboxList))
    }
}

@available(iOS 17.0, *)
struct InboxMedium: View {
    let input: WidgetInput

    var body: some View {
        let s = input.snapshot
        let p = input.palette
        let n = s.inbox.waitingCount
        let quiet = s.isQuietInbox
        HStack(alignment: .top, spacing: 18) {
            Link(destination: url(WidgetLink.inboxList)) {
                VStack(alignment: .leading, spacing: 0) {
                    VStack(alignment: .leading, spacing: 9) {
                        CountText(count: n, size: WidgetCount.size(.medium, n), palette: p)
                        CountWord(text: Word.waiting, palette: p)
                    }
                    Spacer(minLength: 0)
                    Token(label: Word.notices, value: s.inbox.noticesCount, palette: p)
                }
                .frame(width: 76, alignment: .leading)
                .frame(maxHeight: .infinity, alignment: .topLeading)
            }
            if quiet {
                Spacer(minLength: 0)
                VStack { Spacer(minLength: 0); FullBuddy(height: 98, rendering: input.rendering) }
            } else if let a = s.inbox.asks.first {
                Link(destination: url(askLink(a) ?? WidgetLink.inboxList)) {
                    VStack(alignment: .leading, spacing: 0) {
                        HStack(spacing: PillMetrics.headGap) {
                            MetaLine(project: a.projectName, role: a.roleName, size: 12, weight: 500, color: p.second, redacted: input.redacted, bar: p.barOnGround)
                            Spacer(minLength: 0)
                            CornerMark(rendering: input.rendering)
                        }
                        .frame(height: 24)
                        SlotText(text: a.title, size: 18, weight: 600, tracking: -0.014, line: 22, color: p.text, lines: 2, redacted: input.redacted, bar: p.barOnGround)
                            .multilineTextAlignment(.leading)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.top, 8)
                        Spacer(minLength: 0)
                        HStack(spacing: PillMetrics.headGap) {
                            if a.blocking { Chip(text: Word.blocking, palette: p) }
                            Spacer(minLength: 0)
                            Text(input.ago(a.raisedAt)).pillType(12, 500, line: 16).foregroundStyle(p.second).lineLimit(1)
                        }
                        .frame(minHeight: 24)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                }
            } else {
                Spacer(minLength: 0)
                CornerMark(rendering: input.rendering)
            }
        }
        .padding(PillMetrics.inset)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

/// The Large's list: Blocking, then Non-blocking, as many whole rows as fit under the head.
struct InboxListPlan: Equatable {
    struct Group: Equatable {
        let blocking: Bool
        let count: Int
        let asks: [WidgetSnapshot.Ask]
    }

    static let head: CGFloat = 16
    static let row: CGFloat = 50
    static let betweenGroups: CGFloat = 10
    /// Room kept between a Large's head and its list.
    static let underHead: CGFloat = 10

    let groups: [Group]

    init(_ s: WidgetSnapshot, height: CGFloat) {
        var left = height
        var out: [Group] = []
        let blocking = s.inbox.asks.filter(\.blocking)
        let other = s.inbox.asks.filter { !$0.blocking }
        let blockingCount = max(s.inbox.blockingCount, blocking.count)
        let otherCount = max(s.inbox.waitingCount - blockingCount, other.count)
        for (isBlocking, asks, count) in [(true, blocking, blockingCount), (false, other, otherCount)] where !asks.isEmpty {
            let lead = Self.head + (out.isEmpty ? 0 : Self.betweenGroups)
            let fit = Int(((left - lead) / Self.row).rounded(.down))
            guard fit >= 1 else { break }
            let shown = Array(asks.prefix(fit))
            out.append(Group(blocking: isBlocking, count: count, asks: shown))
            left -= lead + CGFloat(shown.count) * Self.row
        }
        groups = out
    }
}

@available(iOS 17.0, *)
struct InboxLarge: View {
    let input: WidgetInput

    var body: some View {
        let s = input.snapshot
        let p = input.palette
        let n = s.inbox.waitingCount
        let quiet = s.isQuietInbox
        GeometryReader { geo in
            let headHeight = CGFloat(WidgetCount.size(.large, n))
            let plan = InboxListPlan(s, height: geo.size.height - 2 * PillMetrics.inset - headHeight - InboxListPlan.underHead)
            VStack(alignment: .leading, spacing: 0) {
                LargeHead(count: n, word: Word.waiting, token: Word.notices, tokenValue: s.inbox.noticesCount, link: WidgetLink.inboxList, mark: !quiet, input: input)
                Spacer(minLength: InboxListPlan.underHead)
                if quiet {
                    HStack { Spacer(minLength: 0); FullBuddy(height: 150, rendering: input.rendering) }
                } else {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(Array(plan.groups.enumerated()), id: \.offset) { i, g in
                            HStack(alignment: .firstTextBaseline, spacing: 4) {
                                Text(g.blocking ? Word.blocking : Word.nonBlocking).pillType(12, 600, line: 16)
                                Text(WidgetCount.text(g.count)).pillType(12, 500, line: 16)
                            }
                            .foregroundStyle(p.second)
                            .frame(height: InboxListPlan.head, alignment: .leading)
                            .padding(.top, i == 0 ? 0 : InboxListPlan.betweenGroups)
                            ForEach(Array(g.asks.enumerated()), id: \.offset) { j, a in
                                InboxRow(ask: a, input: input, hairline: j > 0)
                            }
                        }
                    }
                }
            }
            .padding(PillMetrics.inset)
            .frame(width: geo.size.width, height: geo.size.height, alignment: .topLeading)
        }
    }
}

@available(iOS 17.0, *)
struct InboxRow: View {
    let ask: WidgetSnapshot.Ask
    let input: WidgetInput
    let hairline: Bool

    var body: some View {
        let p = input.palette
        Link(destination: url(askLink(ask) ?? WidgetLink.inboxList)) {
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    ProjectGlyph(icon: ask.projectIcon, name: ask.projectName, size: 14, color: p.second, redacted: input.redacted, bar: p.barOnGround)
                    MetaLine(project: ask.projectName ?? Word.home, role: ask.roleName, size: 12, weight: 500, color: p.second, redacted: input.redacted, bar: p.barOnGround)
                    Spacer(minLength: 4)
                    Text(input.ago(ask.raisedAt)).pillType(12, 500, line: 16).foregroundStyle(p.second).lineLimit(1).fixedSize()
                }
                SlotText(text: ask.title, size: 14, weight: 600, tracking: -0.006, line: 18, color: p.text, fraction: 0.8, redacted: input.redacted, bar: p.barOnGround)
            }
            .frame(maxWidth: .infinity, minHeight: InboxListPlan.row, maxHeight: InboxListPlan.row, alignment: .leading)
            .overlay(alignment: .top) {
                if hairline { Rectangle().fill(p.hairline).frame(height: 1) }
            }
        }
    }
}

/// The Lock Screen's capsule mark, in the system's ink.
@available(iOS 17.0, *)
struct CapsuleMark: View {
    let size: CGFloat

    var body: some View {
        Image("CapsuleMono").renderingMode(.template).resizable().scaledToFit().frame(width: size, height: size).accessibilityHidden(true)
    }
}

@available(iOS 17.0, *)
struct InboxCircular: View {
    let input: WidgetInput

    var body: some View {
        VStack(spacing: 5) {
            CapsuleMark(size: 16)
            Text(WidgetCount.text(input.snapshot.inbox.waitingCount)).pillType(WidgetCount.circularSize, 600, tracking: -0.035).lineLimit(1).minimumScaleFactor(0.6)
        }
        .foregroundStyle(.primary)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .widgetURL(url(WidgetLink.inboxList))
    }
}

@available(iOS 17.0, *)
struct InboxRectangular: View {
    let input: WidgetInput

    var body: some View {
        let s = input.snapshot
        let quiet = s.isQuietInbox
        let top = s.inbox.asks.first
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 6) {
                CapsuleMark(size: 16)
                Text(Word.asks(s))
                    .pillType(15, 600, line: 19)
                    .foregroundStyle(quiet ? HierarchicalShapeStyle.secondary : HierarchicalShapeStyle.primary)
                    .lineLimit(1)
            }
            if !quiet, let a = top {
                SlotText(text: a.title, size: 14, weight: 500, line: 17, color: .primary, lines: 2, redacted: input.redacted, bar: lockBar)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .widgetURL(url(top.flatMap(askLink) ?? WidgetLink.inboxList))
    }
}

/// The inline family draws an image at its own size: `CapsuleMonoInline` is made 19 pt for it.
@available(iOS 17.0, *)
struct InboxInline: View {
    let input: WidgetInput

    var body: some View {
        let s = input.snapshot
        Label {
            Text(Word.asks(s))
        } icon: {
            Image("CapsuleMonoInline").renderingMode(.template)
        }
        .widgetURL(url(WidgetLink.inboxList))
    }
}

// MARK: - Running threads

@available(iOS 17.0, *)
struct RunningWidgetView: View {
    let input: WidgetInput

    var body: some View {
        switch input.family {
        case .systemMedium: RunningMedium(input: input)
        case .systemLarge, .systemExtraLarge: RunningLarge(input: input)
        case .accessoryRectangular: RunningRectangular(input: input)
        default: RunningSmall(input: input)
        }
    }
}

private func threadLink(_ t: WidgetSnapshot.RunningThread) -> String? {
    WidgetLink.thread(t.id, project: t.projectId, discussion: t.isDiscussion)
}

/// A lane: a rounded band in the lane fill, or empty in the rest fill.
@available(iOS 17.0, *)
struct LaneBackground: View {
    let filled: Bool
    let radius: CGFloat
    let palette: PillPalette

    var body: some View {
        RoundedRectangle(cornerRadius: radius, style: .continuous).fill(filled ? palette.lane : palette.laneRest)
    }
}

/// Running Small's measures: three 24 pt lanes 4 apart under the head.
enum RunningSmallPlan {
    static let lanes: CGFloat = 3 * 24 + 2 * 4
    /// Least room between the count and the first lane.
    static let gap: CGFloat = 2

    /// The count's size: its step for its digits, smaller still where the widget is too short for it and the lanes
    /// (a 148 pt Small), so the lanes always sit on the bottom inset.
    static func countSize(_ count: Int, height: CGFloat) -> CGFloat {
        let room = height - 2 * PillMetrics.inset - lanes - gap
        return max(24, min(CGFloat(WidgetCount.size(.small, count)), room.rounded(.down)))
    }
}

@available(iOS 17.0, *)
struct RunningSmall: View {
    let input: WidgetInput

    var body: some View {
        let s = input.snapshot
        let p = input.palette
        let n = s.running.runningCount
        let lanes = Array(s.running.byProject.prefix(3))
        GeometryReader { geo in
            VStack(alignment: .leading, spacing: 0) {
                HStack(alignment: .top, spacing: PillMetrics.headGap) {
                    HStack(alignment: .firstTextBaseline, spacing: 7) {
                        CountText(count: n, size: RunningSmallPlan.countSize(n, height: geo.size.height), palette: p)
                        CountWord(text: Word.running, palette: p)
                    }
                    Spacer(minLength: 0)
                    if smallMarkShown(n) { CornerMark(rendering: input.rendering) }
                }
                Spacer(minLength: RunningSmallPlan.gap)
                VStack(spacing: 4) {
                    ForEach(0..<3, id: \.self) { i in
                        if i < lanes.count {
                            let l = lanes[i]
                            // The app names Home's lane in English: its id says which it is.
                            let name = l.projectId.isEmpty ? Word.home : l.projectName
                            HStack(spacing: 6) {
                                ProjectGlyph(icon: l.projectIcon, name: name, size: 13, color: p.text, redacted: input.redacted, bar: p.barOnLane)
                                SlotText(text: name, size: 12, weight: 500, tracking: -0.012, line: 16, color: p.text, fraction: 0.6, redacted: input.redacted, bar: p.barOnLane)
                                Spacer(minLength: 4)
                                Text(WidgetCount.text(l.count)).pillType(12, 500, line: 16).monospacedDigit().foregroundStyle(p.second).fixedSize()
                            }
                            .padding(.leading, 7)
                            .padding(.trailing, 8)
                            .frame(height: 24)
                            .background(LaneBackground(filled: true, radius: 8, palette: p))
                        } else {
                            LaneBackground(filled: false, radius: 8, palette: p).frame(height: 24)
                        }
                    }
                }
            }
            .padding(PillMetrics.inset)
            .frame(width: geo.size.width, height: geo.size.height, alignment: .topLeading)
        }
        .widgetURL(url(WidgetLink.home))
    }
}

@available(iOS 17.0, *)
struct ThreadLane: View {
    let thread: WidgetSnapshot.RunningThread?
    let input: WidgetInput
    let large: Bool

    var body: some View {
        let p = input.palette
        let height: CGFloat = large ? 48 : 28
        let radius: CGFloat = large ? 12 : 9
        if let t = thread {
            Link(destination: url(threadLink(t) ?? WidgetLink.home)) {
                HStack(spacing: large ? 11 : 7) {
                    ProjectGlyph(icon: t.projectIcon, name: t.projectName, size: large ? 17 : 15, color: p.text, redacted: input.redacted, bar: p.barOnLane)
                    if large {
                        VStack(alignment: .leading, spacing: 0) {
                            SlotText(text: t.title, size: 13, weight: 600, line: 17, color: p.text, fraction: 0.8, redacted: input.redacted, bar: p.barOnLane)
                            MetaLine(project: t.projectName ?? Word.home, role: t.roleName, size: 12, weight: 500, color: p.second, redacted: input.redacted, bar: p.barOnLane)
                        }
                    } else {
                        SlotText(text: t.title, size: 13, weight: 600, line: 16, color: p.text, fraction: 0.8, redacted: input.redacted, bar: p.barOnLane)
                    }
                    Spacer(minLength: 4)
                    Text(input.ago(t.startedAt)).pillType(12, 500, line: 16).monospacedDigit().foregroundStyle(p.second).lineLimit(1).fixedSize()
                }
                .padding(.leading, large ? 14 : 9)
                .padding(.trailing, large ? 16 : 12)
                .frame(height: height)
                .background(LaneBackground(filled: true, radius: radius, palette: p))
            }
        } else {
            LaneBackground(filled: false, radius: radius, palette: p).frame(height: height)
        }
    }
}

@available(iOS 17.0, *)
struct RunningMedium: View {
    let input: WidgetInput

    var body: some View {
        let s = input.snapshot
        let p = input.palette
        let n = s.running.runningCount
        let threads = s.running.threads
        HStack(alignment: .top, spacing: 18) {
            Link(destination: url(WidgetLink.home)) {
                VStack(alignment: .leading, spacing: 9) {
                    CountText(count: n, size: WidgetCount.size(.medium, n), palette: p)
                    CountWord(text: Word.running, palette: p)
                }
                .frame(width: 76, alignment: .leading)
                .frame(maxHeight: .infinity, alignment: .topLeading)
            }
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: PillMetrics.headGap) {
                    Token(label: Word.queued, value: s.running.queuedCount, palette: p)
                    Spacer(minLength: 0)
                    CornerMark(rendering: input.rendering)
                }
                .frame(height: 24)
                Spacer(minLength: 0)
                VStack(spacing: 6) {
                    ForEach(0..<3, id: \.self) { i in
                        ThreadLane(thread: i < threads.count ? threads[i] : nil, input: input, large: false)
                    }
                }
            }
        }
        .padding(PillMetrics.inset)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

/// Running Large's lanes: five 48 pt lanes 6 apart on a full Large (338 x 354), as many whole lanes as fit on less.
enum RunningLargePlan {
    static func lanes(height: CGFloat, count: Int) -> Int {
        let room = height - 2 * PillMetrics.inset - CGFloat(WidgetCount.size(.large, count))
        return max(0, min(5, Int(((room + 6) / 54).rounded(.down))))
    }
}

@available(iOS 17.0, *)
struct RunningLarge: View {
    let input: WidgetInput

    var body: some View {
        let s = input.snapshot
        let n = s.running.runningCount
        let threads = s.running.threads
        GeometryReader { geo in
            let count = RunningLargePlan.lanes(height: geo.size.height, count: n)
            VStack(alignment: .leading, spacing: 0) {
                LargeHead(count: n, word: Word.running, token: Word.queued, tokenValue: s.running.queuedCount, link: WidgetLink.home, mark: true, input: input)
                Spacer(minLength: 0)
                VStack(spacing: 6) {
                    ForEach(0..<count, id: \.self) { i in
                        ThreadLane(thread: i < threads.count ? threads[i] : nil, input: input, large: true)
                    }
                }
            }
            .padding(PillMetrics.inset)
            .frame(width: geo.size.width, height: geo.size.height, alignment: .topLeading)
        }
    }
}

@available(iOS 17.0, *)
struct RunningRectangular: View {
    let input: WidgetInput

    var body: some View {
        let s = input.snapshot
        let quiet = s.isQuietRunning
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 6) {
                CapsuleMark(size: 16)
                Text(Word.threads(s))
                    .pillType(15, 600, line: 19)
                    .foregroundStyle(quiet ? HierarchicalShapeStyle.secondary : HierarchicalShapeStyle.primary)
                    .lineLimit(1)
            }
            if !quiet {
                ForEach(Array(s.running.threads.prefix(2).enumerated()), id: \.offset) { _, t in
                    HStack(spacing: 6) {
                        SlotText(text: t.title, size: 14, weight: 500, line: 17, color: .primary, fraction: 0.8, redacted: input.redacted, bar: lockBar)
                        Spacer(minLength: 4)
                        Text(input.ago(t.startedAt)).pillType(14, 500, line: 17).foregroundStyle(.secondary).monospacedDigit().lineLimit(1).fixedSize()
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .widgetURL(url(WidgetLink.home))
    }
}

// MARK: - Quick capture

@available(iOS 17.0, *)
struct CaptureWidgetView: View {
    let input: WidgetInput

    var body: some View {
        switch input.family {
        case .systemMedium: CaptureHome(input: input, medium: true)
        case .accessoryCircular: CaptureCircular(input: input)
        case .accessoryRectangular: CaptureRectangular(input: input)
        default: CaptureHome(input: input, medium: false)
        }
    }
}

@available(iOS 17.0, *)
struct CaptureHome: View {
    let input: WidgetInput
    let medium: Bool

    var body: some View {
        let p = input.palette
        let d = input.destination
        VStack(alignment: .leading, spacing: 0) {
            // Only the name shares its line with the corner mark: the label under it (`New discussion`) has the
            // widget's whole width, so it never ends in an ellipsis on a 148 pt Small.
            VStack(alignment: .leading, spacing: 2) {
                Text(input.destinationName)
                    .pillType(medium ? 20 : 17, 600, line: medium ? 24 : 22)
                    .foregroundStyle(p.text)
                    .lineLimit(1)
                    .privacySensitive()
                    .padding(.trailing, PillMetrics.cornerMark.width + PillMetrics.headGap)
                Text(d.label).pillType(13, 500, line: 16).foregroundStyle(p.second).lineLimit(1)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .overlay(alignment: .topTrailing) { CornerMark(rendering: input.rendering) }
            Spacer(minLength: 0)
            CaptureCapsule(input: input, medium: medium)
        }
        .padding(PillMetrics.inset)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .widgetURL(url(WidgetLink.newThread(project: d.projectId)))
    }
}

/// Dictate and Type: two equal halves of one capsule, each its own button, the outer ends round and the inner ends
/// square at a seam 7% of the capsule's height (the brand capsule's 7 on 100), to the nearest half point. Small: 2:1,
/// glyphs 24 nudged 3 toward the middle. Medium: 56 tall, glyph 22 and its word, 8 apart.
@available(iOS 17.0, *)
struct CaptureCapsule: View {
    let input: WidgetInput
    let medium: Bool

    static func seam(_ height: CGFloat) -> CGFloat {
        (height * 0.07 * 2).rounded() / 2
    }

    var body: some View {
        if medium {
            halves(height: 56).frame(height: 56)
        } else {
            GeometryReader { g in
                halves(height: g.size.height).frame(width: g.size.width, height: g.size.height)
            }
            .aspectRatio(2, contentMode: .fit)
            .frame(maxWidth: .infinity)
        }
    }

    private func halves(height: CGFloat) -> some View {
        let p = input.palette
        let project = input.destination.projectId
        return HStack(spacing: Self.seam(height)) {
            half(word: Word.dictate, glyph: "GlyphMic", fill: p.dictateFill, ink: p.dictateGlyph, nudge: 3, intent: PillWidgetDictateIntent(projectId: project), accent: true)
            half(word: Word.type, glyph: "GlyphCompose", fill: p.typeFill, ink: p.typeGlyph, nudge: -3, intent: PillWidgetOpenIntent(link: WidgetLink.newThread(project: project) ?? WidgetLink.home), accent: false)
        }
        .clipShape(Capsule(style: .continuous))
    }

    @ViewBuilder
    private func half<I: AppIntent>(word: String, glyph: String, fill: Color, ink: Color, nudge: CGFloat, intent: I, accent: Bool) -> some View {
        let accented = input.rendering != .fullColor
        Button(intent: intent) {
            ZStack {
                Rectangle().fill(fill)
                Group {
                    if medium {
                        HStack(spacing: 8) {
                            Image(glyph).renderingMode(.template).resizable().scaledToFit().frame(width: 22, height: 22)
                            Text(word).pillType(15, 600, line: 20).lineLimit(1)
                        }
                    } else {
                        Image(glyph).renderingMode(.template).resizable().scaledToFit().frame(width: 24, height: 24).offset(x: nudge)
                    }
                }
                .foregroundStyle(ink)
                .blendMode(accented && accent ? .destinationOut : .normal)
            }
            .compositingGroup()
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(word)
        .modifier(Accentable(on: accent))
    }
}

private struct Accentable: ViewModifier {
    let on: Bool

    func body(content: Content) -> some View {
        content.widgetAccentable(on)
    }
}

@available(iOS 17.0, *)
struct CaptureCircular: View {
    let input: WidgetInput

    // A button over the whole circle (the trusted Dictate handoff, `PillWidgetDictateIntent`), drawn exactly as before.
    var body: some View {
        Button(intent: PillWidgetDictateIntent(projectId: input.destination.projectId)) {
            Image("GlyphMic").renderingMode(.template).resizable().scaledToFit().frame(width: 30, height: 30)
                .foregroundStyle(.primary)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Dictate")
    }
}

@available(iOS 17.0, *)
struct CaptureRectangular: View {
    let input: WidgetInput

    var body: some View {
        let d = input.destination
        // A button over the whole row (the trusted Dictate handoff, `PillWidgetDictateIntent`), drawn exactly as before.
        Button(intent: PillWidgetDictateIntent(projectId: d.projectId)) {
            HStack(spacing: 8) {
                ZStack {
                    Circle().fill(Color.white.opacity(0.17))
                    Image("GlyphMic").renderingMode(.template).resizable().scaledToFit().frame(width: 23, height: 23).foregroundStyle(.primary)
                }
                .frame(width: 48, height: 48)
                VStack(alignment: .leading, spacing: 0) {
                    Text("Dictate").pillType(15, 600, line: 19).foregroundStyle(.primary).lineLimit(1)
                    Text(input.destinationName).pillType(14, 500, line: 17).foregroundStyle(.secondary).lineLimit(1).privacySensitive()
                }
                Spacer(minLength: 0)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}
