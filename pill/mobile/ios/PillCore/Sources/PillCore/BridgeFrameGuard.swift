// Which script messages may reach the Capacitor bridge, kept free of WebKit so it is tested on any platform.
//
// WebKit exposes every `window.webkit.messageHandlers.*` handler to every frame of the page, iframes included, and
// before 9.2.0 Capacitor's own handler (`WebViewDelegationHandler`, registered as "bridge") checked neither the frame nor
// its origin (GHSA-7h4g-wwcm-g79w). It does now, and this check stays in front of it, whatever Capacitor is pinned.
// Pill renders untrusted HTML in sandboxed iframes (`HtmlView`): with neither check such a frame could post a call
// to `PillNative` (the vault, push registration, lock-screen answers) straight past the page. The app
// (`MainViewController`) puts a guard in front of Capacitor's handler that asks this predicate first.

import Foundation

public enum BridgeFrameGuard {
    /// The name Capacitor registers its script message handler under (`WebViewDelegationHandler.handlerName`).
    public static let handlerName = "bridge"

    /// True only for a message from the main frame whose security origin is exactly one of the app's own origins
    /// (scheme, host and port; `capacitor://localhost` for the bundled app). Anything else (an iframe, sandboxed or
    /// not; an opaque origin; a page the main frame was navigated to) is dropped before Capacitor sees it.
    ///
    /// `port` is what `WKSecurityOrigin.port` gives: 0 for the scheme's default port.
    public static func allows(isMainFrame: Bool, scheme: String, host: String, port: Int, appOrigins: [URL]) -> Bool {
        guard isMainFrame else { return false }
        guard let origin = Origin(scheme: scheme, host: host, port: port) else { return false }
        return appOrigins.contains { Origin(url: $0) == origin }
    }

    /// A tuple origin, normalized: lowercase scheme and host, the default port as 0.
    struct Origin: Equatable {
        let scheme: String
        let host: String
        let port: Int

        init?(scheme: String, host: String, port: Int) {
            let scheme = scheme.lowercased()
            let host = host.lowercased()
            // An opaque origin (a sandboxed iframe, `data:`, `about:`) has no scheme or host: never the app's.
            guard !scheme.isEmpty, !host.isEmpty, port >= 0 else { return nil }
            self.scheme = scheme
            self.host = host
            self.port = Origin.defaultPorts[scheme] == port ? 0 : port
        }

        init?(url: URL) {
            guard let scheme = url.scheme, let host = url.host else { return nil }
            self.init(scheme: scheme, host: host, port: url.port ?? 0)
        }

        private static let defaultPorts: [String: Int] = ["http": 80, "https": 443]
    }
}
