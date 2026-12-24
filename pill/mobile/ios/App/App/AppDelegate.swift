import BackgroundTasks
import UIKit
import Capacitor
import PillCore
import UserNotifications

/// Pill's time in the back, as iOS gives it to any app (Mobile M7A): no audio, location or other mode kept on to stay
/// awake. Sent to the back, the app asks for the short grace iOS gives (about 30 s), so the page's line to the hub stays
/// up through an app switch and what it hears is saved; before the grace ends the page is told to save, and the grace
/// is given back. And iOS may wake the app now and then to fetch (`BGAppRefreshTask`, and a silent push): the page is
/// told to check its line and catch up, and given a short while to.
enum BackgroundSync {
    /// The refresh task iOS runs (`BGTaskSchedulerPermittedIdentifiers` in Info.plist).
    static let refreshTask = "dev.pill.app.sync"
    /// The grace asked for on going to the back.
    static let graceTask = "dev.pill.app.sync-grace"
    /// For `PillNativePlugin` to tell the page: woken in the back to fetch (`pillsyncwake`).
    static let wake = Notification.Name("dev.pill.app.syncWake")
    /// For `PillNativePlugin` to tell the page: the grace in the back ends, save now (`pillbackgroundexpiring`).
    static let expiring = Notification.Name("dev.pill.app.backgroundExpiring")
    /// The soonest iOS may wake the app again to fetch; it decides when, from how the app is used.
    static let refreshEvery: TimeInterval = 15 * 60
    /// How long a refresh keeps the app up for the page to catch up and save.
    static let refreshFor: TimeInterval = 20
    /// How long a push that woke the app keeps it up for the page to catch up and save: a moment's worth, well inside the
    /// 30 s iOS gives, so iOS goes on waking the app for the next.
    static let pushFor: TimeInterval = 6
    /// Into the grace: when the page is told to save, and when the grace is given back (before iOS takes it).
    static let graceSaveAt: TimeInterval = 22
    static let graceEndAt: TimeInterval = 25
}

class AppDelegate: NSObject, UIApplicationDelegate {
    /// The grace asked for on going to the back; `.invalid` when none is held. Main thread only.
    private var graceTask: UIBackgroundTaskIdentifier = .invalid
    private var graceSteps: [DispatchWorkItem] = []

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        // Set before launch finishes so a tap that launched the app still reaches the handler.
        UNUserNotificationCenter.current().delegate = QuickApproveHandler.shared
        PillNotificationCategories.register()
        // Pill's App Shortcuts (Ask Pill, Dictate to Pill, Open Inbox) indexed for Shortcuts, Spotlight and Siri from the
        // first launch, before any pairing: they are offered without setup.
        PillAppShortcuts.updateAppShortcutParameters()
        // Registered before launch finishes, as BGTaskScheduler requires.
        BGTaskScheduler.shared.register(forTaskWithIdentifier: BackgroundSync.refreshTask, using: nil) { [weak self] task in
            guard let self, let refresh = task as? BGAppRefreshTask else {
                task.setTaskCompleted(success: false)
                return
            }
            DispatchQueue.main.async { self.refresh(refresh) }
        }
        // The app's scene going to the back and coming back (these are posted for a scene-based app too).
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(didEnterBackground), name: UIApplication.didEnterBackgroundNotification, object: nil)
        center.addObserver(self, selector: #selector(willEnterForeground), name: UIApplication.willEnterForegroundNotification, object: nil)
        return true
    }

    // MARK: - Background sync

    @objc private func didEnterBackground() {
        scheduleRefresh()
        beginGrace()
    }

    @objc private func willEnterForeground() {
        endGrace()
    }

    /// Asks for the grace iOS gives an app sent to the back. Told it ends (iOS's own handler, or ours a little sooner),
    /// the page saves and the task is ended at once: one task at a time, never leaked.
    private func beginGrace() {
        endGrace()
        let app = UIApplication.shared
        graceTask = app.beginBackgroundTask(withName: BackgroundSync.graceTask) { [weak self] in
            NotificationCenter.default.post(name: BackgroundSync.expiring, object: nil)
            self?.endGrace()
        }
        guard graceTask != .invalid else { return }
        let save = DispatchWorkItem { NotificationCenter.default.post(name: BackgroundSync.expiring, object: nil) }
        let end = DispatchWorkItem { [weak self] in self?.endGrace() }
        graceSteps = [save, end]
        DispatchQueue.main.asyncAfter(deadline: .now() + BackgroundSync.graceSaveAt, execute: save)
        DispatchQueue.main.asyncAfter(deadline: .now() + BackgroundSync.graceEndAt, execute: end)
    }

    private func endGrace() {
        graceSteps.forEach { $0.cancel() }
        graceSteps = []
        guard graceTask != .invalid else { return }
        let task = graceTask
        graceTask = .invalid
        UIApplication.shared.endBackgroundTask(task)
    }

    /// Asks iOS to wake the app to fetch, no sooner than `refreshEvery` from now (one request stands at a time).
    private func scheduleRefresh() {
        let request = BGAppRefreshTaskRequest(identifier: BackgroundSync.refreshTask)
        request.earliestBeginDate = Date(timeIntervalSinceNow: BackgroundSync.refreshEvery)
        do {
            try BGTaskScheduler.shared.submit(request)
        } catch {
            // Background App Refresh turned off, or the simulator: the app catches up when it is opened.
        }
    }

    /// Woken to fetch: the next wake asked for, the page told to check its line, and the task ended once it has had
    /// `refreshFor` (or as iOS ends it). With no page loaded (iOS launched the app for this alone) there is nothing to
    /// catch up here, and the task ends at once with no next wake asked for (`didEnterBackground` asks again after the
    /// app is next used), so iOS never keeps launching a page-less app only to end it; the page catches up on its own
    /// when it is opened. Main thread.
    private func refresh(_ task: BGAppRefreshTask) {
        // No page loaded (iOS launched the app for this alone): nothing to catch up, so the time is given back at once.
        guard PillLinks.shared.plugin != nil else {
            task.setTaskCompleted(success: false)
            return
        }
        scheduleRefresh()
        var finished = false
        let finish = { (ok: Bool) in
            DispatchQueue.main.async {
                guard !finished else { return }
                finished = true
                // The handler holds `finish`, which holds the task: let go, so neither keeps the other.
                task.expirationHandler = nil
                task.setTaskCompleted(success: ok)
            }
        }
        task.expirationHandler = { finish(false) }
        NotificationCenter.default.post(name: BackgroundSync.wake, object: nil)
        DispatchQueue.main.asyncAfter(deadline: .now() + BackgroundSync.refreshFor) { finish(true) }
    }

    func application(
        _ application: UIApplication,
        configurationForConnecting connectingSceneSession: UISceneSession,
        options: UIScene.ConnectionOptions
    ) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(name: nil, sessionRole: connectingSceneSession.role)
        configuration.delegateClass = SceneDelegate.self
        return configuration
    }

    /// Portrait only on a phone; every orientation on an iPad (and any other idiom), which iPad multitasking needs.
    /// Answered here, by idiom, rather than through `ApplicationDelegateProxy`, so the policy stays fixed and never
    /// depends on the Capacitor bridge's state.
    func application(
        _ application: UIApplication,
        supportedInterfaceOrientationsFor window: UIWindow?
    ) -> UIInterfaceOrientationMask {
        Self.supportedOrientations(for: window)
    }

    static func supportedOrientations(for window: UIWindow?) -> UIInterfaceOrientationMask {
        // A window not yet in a scene can report `.unspecified`: the device's own idiom decides then.
        var idiom = window?.traitCollection.userInterfaceIdiom ?? .unspecified
        if idiom == .unspecified { idiom = UIDevice.current.userInterfaceIdiom }
        return idiom == .phone ? .portrait : .all
    }

    // APNs answers `registerForRemoteNotifications()` here; `PillNativePlugin.pushRegister` waits for it.
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        NotificationCenter.default.post(name: .capacitorDidRegisterForRemoteNotifications, object: deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        NotificationCenter.default.post(name: .capacitorDidFailToRegisterForRemoteNotifications, object: error)
    }

    // A silent push (`content-available`) never shows anything. The one thing it may do is take back earlier
    // notifications: a `dismiss` from the paired hub, checked (`pill.h`) before anything is decrypted, as in the
    // notification service extension. Any push of the paired hub's own that finds the app not in front also has the page
    // check its line and catch up, and holds the app up a short while for it (`pushFor`): iOS suspends it again the moment
    // it is answered. In front, the page is awake and hears its line already. Anything else is ignored.
    func application(
        _ application: UIApplication,
        didReceiveRemoteNotification userInfo: [AnyHashable: Any],
        fetchCompletionHandler completionHandler: @escaping (UIBackgroundFetchResult) -> Void
    ) {
        let dismiss = PushInbox.silentDismiss(for: userInfo, store: AppGroupKeychain.shared)
        guard dismiss != nil || PushInbox.isFromPairedHub(userInfo, store: AppGroupKeychain.shared) else {
            completionHandler(.noData)
            return
        }
        // The page catches up only where there is one (iOS may have launched the app for this alone) and it is not in front.
        let catchesUp = PillLinks.shared.plugin != nil && application.applicationState != .active
        // Answered once, on the main thread, by whichever comes first below; `pushFor` from now at the latest, whatever
        // the page or the notification centre does. No data when the push had nothing for the app to do.
        var finished = false
        var latest: DispatchWorkItem?
        let finish = {
            guard !finished else { return }
            finished = true
            latest?.cancel()
            latest = nil
            completionHandler(catchesUp || dismiss != nil ? .newData : .noData)
        }
        let end = DispatchWorkItem(block: finish)
        latest = end
        DispatchQueue.main.asyncAfter(deadline: .now() + BackgroundSync.pushFor, execute: end)
        if catchesUp { NotificationCenter.default.post(name: BackgroundSync.wake, object: nil) }
        if let badge = dismiss?.badge { setBadge(badge) }
        guard let collapseId = dismiss?.collapseId else {
            if !catchesUp { finish() }
            return
        }
        DeliveredNotifications.remove(collapseId: collapseId) {
            if !catchesUp { DispatchQueue.main.async(execute: finish) }
        }
    }

    private func setBadge(_ badge: Int) {
        if #available(iOS 17.0, *) {
            UNUserNotificationCenter.current().setBadgeCount(badge)
        } else {
            DispatchQueue.main.async { UIApplication.shared.applicationIconBadgeNumber = badge }
        }
    }
}
