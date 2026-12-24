import SwiftUI
import Capacitor

@main
struct CapacitorApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) var appDelegate

    var body: some Scene {
        WindowGroup {
            CapacitorView()
                .background(Color("LaunchBackground"))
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
