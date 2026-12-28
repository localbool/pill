import SwiftUI
import Capacitor

@main
struct CapacitorApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) var appDelegate
    /// Never the launch screen's `LaunchBackground` (Pill Default's Dark): it would show past the page's edges.
    @ObservedObject private var ground = ChromeGround.shared

    var body: some Scene {
        WindowGroup {
            CapacitorView()
                .background(Color(uiColor: ground.color))
                .ignoresSafeArea()
                .onOpenURL { url in
                    #if DEBUG
                    // Debug builds only: the share sheet's visual preview (`DebugSharePreview`), never a web link.
                    if DebugSharePreview.handle(url) { return }
                    #endif
                    SceneDelegateProxy.shared.handle(openURL: url)
                }
                .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
                    SceneDelegateProxy.shared.handle(userActivity: activity)
                }
        }
    }
}
