import PillCore
import UIKit

/// The iPad app's hardware keyboard shortcuts: what holding ⌘ lists (iPadOS's shortcut overlay), and what each one asks
/// of the page. A fixed catalog: every command maps to one hardcoded `pill:shortcut` event (`shell/shortcuts.ts`), with
/// nothing interpolated into the script, and the page reads its `detail` against the same fixed list again.
///
/// Listed in three runs, in this order: Navigation (Back, Forward, Home, Inbox, Files, Settings), Projects (1–9), and
/// Workspace (Search & Commands, New Thread, Toggle Sidebar). The overlay draws a view controller's commands in the
/// order they are given.
enum PillKeyCommand: String, CaseIterable {
    case back
    case forward
    case home
    case inbox
    case files
    case settings
    case project1, project2, project3, project4, project5, project6, project7, project8, project9
    case search
    case newThread
    case sidebar

    /// The key, with `modifiers`.
    var input: String {
        switch self {
        case .back: return "["
        case .forward: return "]"
        case .home: return "h"
        case .inbox: return "i"
        case .files: return "f"
        case .settings: return ","
        case .project1: return "1"
        case .project2: return "2"
        case .project3: return "3"
        case .project4: return "4"
        case .project5: return "5"
        case .project6: return "6"
        case .project7: return "7"
        case .project8: return "8"
        case .project9: return "9"
        case .search: return "k"
        case .newThread: return "n"
        case .sidebar: return "\\"
        }
    }

    var modifiers: UIKeyModifierFlags {
        switch self {
        case .home, .inbox, .files: return [.command, .shift]
        default: return .command
        }
    }

    /// What the overlay says, in Pill's own words.
    var title: String {
        switch self {
        case .back: return NSLocalizedString("Back", comment: "")
        case .forward: return NSLocalizedString("Forward", comment: "")
        case .home: return NSLocalizedString("Home", comment: "")
        case .inbox: return NSLocalizedString("Inbox", comment: "")
        case .files: return NSLocalizedString("Files", comment: "")
        case .settings: return NSLocalizedString("Settings", comment: "")
        case .project1: return Self.project("1")
        case .project2: return Self.project("2")
        case .project3: return Self.project("3")
        case .project4: return Self.project("4")
        case .project5: return Self.project("5")
        case .project6: return Self.project("6")
        case .project7: return Self.project("7")
        case .project8: return Self.project("8")
        case .project9: return Self.project("9")
        case .search: return NSLocalizedString("Search & Commands", comment: "")
        case .newThread: return NSLocalizedString("New Thread", comment: "")
        case .sidebar: return NSLocalizedString("Toggle Sidebar", comment: "")
        }
    }

    private static func project(_ number: String) -> String {
        Say.fill(NSLocalizedString("Project %@", comment: "A project by its place in the sidebar"), number)
    }

    /// The event the page is handed: one fixed literal per command, never built from anything at run time.
    var script: String {
        switch self {
        case .back: return #"window.dispatchEvent(new CustomEvent("pill:shortcut",{detail:{action:"back"}}))"#
        case .forward: return #"window.dispatchEvent(new CustomEvent("pill:shortcut",{detail:{action:"forward"}}))"#
        case .home: return #"window.dispatchEvent(new CustomEvent("pill:shortcut",{detail:{action:"home"}}))"#
        case .inbox: return #"window.dispatchEvent(new CustomEvent("pill:shortcut",{detail:{action:"inbox"}}))"#
        case .files: return #"window.dispatchEvent(new CustomEvent("pill:shortcut",{detail:{action:"files"}}))"#
        case .settings: return #"window.dispatchEvent(new CustomEvent("pill:shortcut",{detail:{action:"settings"}}))"#
        case .project1: return #"window.dispatchEvent(new CustomEvent("pill:shortcut",{detail:{action:"project",index:1}}))"#
        case .project2: return #"window.dispatchEvent(new CustomEvent("pill:shortcut",{detail:{action:"project",index:2}}))"#
        case .project3: return #"window.dispatchEvent(new CustomEvent("pill:shortcut",{detail:{action:"project",index:3}}))"#
        case .project4: return #"window.dispatchEvent(new CustomEvent("pill:shortcut",{detail:{action:"project",index:4}}))"#
        case .project5: return #"window.dispatchEvent(new CustomEvent("pill:shortcut",{detail:{action:"project",index:5}}))"#
        case .project6: return #"window.dispatchEvent(new CustomEvent("pill:shortcut",{detail:{action:"project",index:6}}))"#
        case .project7: return #"window.dispatchEvent(new CustomEvent("pill:shortcut",{detail:{action:"project",index:7}}))"#
        case .project8: return #"window.dispatchEvent(new CustomEvent("pill:shortcut",{detail:{action:"project",index:8}}))"#
        case .project9: return #"window.dispatchEvent(new CustomEvent("pill:shortcut",{detail:{action:"project",index:9}}))"#
        case .search: return #"window.dispatchEvent(new CustomEvent("pill:shortcut",{detail:{action:"search"}}))"#
        case .newThread: return #"window.dispatchEvent(new CustomEvent("pill:shortcut",{detail:{action:"new"}}))"#
        case .sidebar: return #"window.dispatchEvent(new CustomEvent("pill:shortcut",{detail:{action:"sidebar"}}))"#
        }
    }

    /// The command for `action` (the handler's selector). The command's id rides in its `propertyList`, the only thing
    /// the handler reads back from it.
    func keyCommand(action: Selector) -> UIKeyCommand {
        let command = UIKeyCommand(
            title: title,
            image: nil,
            action: action,
            input: input,
            modifierFlags: modifiers,
            propertyList: rawValue,
            alternates: [],
            discoverabilityTitle: title,
            attributes: [],
            state: .off
        )
        // Ahead of the text system and WebKit's own handling (⌘[ / ⌘] in a field, say): the page's own guards decide.
        command.wantsPriorityOverSystemBehavior = true
        // A held key steps once: UIKit repeats a key command while it is held, which would replay Back, Search or the
        // sidebar's toggle past the page's 80ms dedupe. Before iOS 26 (or an older SDK) `PillKeyCommandRepeatGate` in
        // `MainViewController` drops the repeats instead.
        #if compiler(>=6.2)
        if #available(iOS 26.0, *) {
            command.repeatBehavior = .nonRepeatable
        }
        #endif
        return command
    }

    /// Every command, in the overlay's order.
    static func keyCommands(action: Selector) -> [UIKeyCommand] {
        allCases.map { $0.keyCommand(action: action) }
    }

    /// The command a fired `UIKeyCommand` stands for, or nil for one not in this catalog.
    static func from(_ command: UIKeyCommand) -> PillKeyCommand? {
        guard let id = command.propertyList as? String else { return nil }
        return PillKeyCommand(rawValue: id)
    }
}

/// Drops a held key command's repeats where UIKit cannot be told not to repeat it (before iOS 26, or built with an older
/// SDK). The same command again within `window` of the last one seen is a repeat: dropped, and the window moves on with
/// it, so a whole held stream is dropped, never let through every `window`. Another command, or the same one after a
/// pause, runs. `reset()` on key-up or cancel, so a quick deliberate second press is never taken for a repeat. Pure:
/// handed monotonic time (`ProcessInfo.processInfo.systemUptime`).
struct PillKeyCommandRepeatGate {
    /// Longer than UIKit's first repeat delay and its repeat interval, shorter than two deliberate presses.
    static let window: TimeInterval = 0.55

    private(set) var last: (id: String, at: TimeInterval)?

    /// Whether `id` at `now` is a held key's repeat (true: drop it). Notes it either way.
    mutating func shouldDrop(id: String, now: TimeInterval) -> Bool {
        if let seen = last, seen.id == id, now >= seen.at, now - seen.at < Self.window {
            last = (id, now)
            return true
        }
        last = (id, now)
        return false
    }

    mutating func reset() {
        last = nil
    }
}
