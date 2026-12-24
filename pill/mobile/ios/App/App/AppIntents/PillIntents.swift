// Pill's App Intents, for Shortcuts, Siri and the Action Button: Ask Pill (an optional prompt, an optional
// destination), Dictate to Pill (an optional destination) and Open Inbox. Each opens the app, keeps what it was asked
// in the App Group Keychain (`IntentHandoff`, five minutes, taken once by `getPendingIntent`), and opens
// `pill://intent/<action>[?project=<id>]` for the web app; the prompt never rides in the link, and nothing is sent on
// its own: a prompt lands as a draft. A Shortcut with no destination chosen goes to the Assistant (its In-app chat
// while that is on), named explicitly. Dictation starts only for the handoff the app takes, never behind the App lock:
// one that comes while it is up, or finds its place after it engaged, opens the composer without the mic. (A widget's
// Dictate is the same handoff, `PillWidgetDictateIntent`, with no destination when it names no project: Home.)

import AppIntents
import Foundation
import PillCore

/// Hands an intent to the web app.
enum IntentLauncher {
    @MainActor
    static func launch(_ action: IntentAction, prompt: String? = nil, destination: ShareDestination? = nil) {
        let handoff = IntentHandoff(action: action, prompt: prompt, destination: destination, createdAt: IntentHandoff.nowMs())
        // Kept or not, the link still opens the right screen; only the prompt would be missing.
        try? handoff.save(to: AppGroupKeychain.shared)
        PillLinks.shared.open(handoff.link)
    }
}

struct AskPillIntent: AppIntent {
    static var title: LocalizedStringResource = "Ask Pill"
    static var description = IntentDescription("Opens a draft to your Assistant or a project.")
    static var openAppWhenRun: Bool = true

    @Parameter(title: "Prompt")
    var prompt: String?

    @Parameter(title: "Destination")
    var destination: PillDestinationEntity?

    @MainActor
    func perform() async throws -> some IntentResult {
        IntentLauncher.launch(.ask, prompt: prompt, destination: destination?.destination ?? .assistant)
        return .result()
    }
}

struct DictateToPillIntent: AppIntent {
    static var title: LocalizedStringResource = "Dictate to Pill"
    static var description = IntentDescription("Opens Pill ready to dictate to your Assistant or a project.")
    static var openAppWhenRun: Bool = true

    @Parameter(title: "Destination")
    var destination: PillDestinationEntity?

    @MainActor
    func perform() async throws -> some IntentResult {
        IntentLauncher.launch(.dictate, destination: destination?.destination ?? .assistant)
        return .result()
    }
}

struct OpenInboxIntent: AppIntent {
    static var title: LocalizedStringResource = "Open Inbox"
    static var description = IntentDescription("Opens Pill's Inbox.")
    static var openAppWhenRun: Bool = true

    @MainActor
    func perform() async throws -> some IntentResult {
        IntentLauncher.launch(.inbox)
        return .result()
    }
}

/// The App Shortcuts Pill offers without setup: in Shortcuts, Spotlight, Siri, and for the Action Button. Every phrase
/// names the app (`\(.applicationName)`), as Siri requires.
struct PillAppShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: AskPillIntent(),
            phrases: [
                "Ask \(.applicationName)",
                "New \(.applicationName) message",
            ],
            shortTitle: "Ask Pill",
            systemImageName: "bubble.left"
        )
        AppShortcut(
            intent: DictateToPillIntent(),
            phrases: [
                "Dictate to \(.applicationName)",
                "Talk to \(.applicationName)",
            ],
            shortTitle: "Dictate to Pill",
            systemImageName: "mic"
        )
        AppShortcut(
            intent: OpenInboxIntent(),
            phrases: [
                "Open \(.applicationName) Inbox",
                "Show my \(.applicationName) Inbox",
            ],
            shortTitle: "Open Inbox",
            systemImageName: "tray"
        )
    }
}
