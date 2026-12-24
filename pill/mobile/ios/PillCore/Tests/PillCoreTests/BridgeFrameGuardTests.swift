import Foundation
import PillCore
import XCTest

final class BridgeFrameGuardTests: XCTestCase {
    private let app = [URL(string: "capacitor://localhost")!]

    func testTheAppsOwnMainFrameIsAllowed() {
        XCTAssertTrue(BridgeFrameGuard.allows(isMainFrame: true, scheme: "capacitor", host: "localhost", port: 0, appOrigins: app))
    }

    func testSchemeAndHostAreCaseInsensitive() {
        XCTAssertTrue(BridgeFrameGuard.allows(isMainFrame: true, scheme: "Capacitor", host: "LOCALHOST", port: 0, appOrigins: app))
    }

    func testAnIframeIsDroppedEvenAtTheAppsOrigin() {
        // A same-origin iframe (or one WebKit reports with the app's origin) still never reaches the bridge.
        XCTAssertFalse(BridgeFrameGuard.allows(isMainFrame: false, scheme: "capacitor", host: "localhost", port: 0, appOrigins: app))
    }

    func testASandboxedIframesOpaqueOriginIsDropped() {
        XCTAssertFalse(BridgeFrameGuard.allows(isMainFrame: false, scheme: "", host: "", port: 0, appOrigins: app))
        // Even if WebKit ever reported an opaque origin for the main frame.
        XCTAssertFalse(BridgeFrameGuard.allows(isMainFrame: true, scheme: "", host: "", port: 0, appOrigins: app))
        XCTAssertFalse(BridgeFrameGuard.allows(isMainFrame: true, scheme: "about", host: "", port: 0, appOrigins: app))
    }

    func testAMainFrameNavigatedElsewhereIsDropped() {
        XCTAssertFalse(BridgeFrameGuard.allows(isMainFrame: true, scheme: "https", host: "evil.example", port: 0, appOrigins: app))
        XCTAssertFalse(BridgeFrameGuard.allows(isMainFrame: true, scheme: "https", host: "localhost", port: 0, appOrigins: app))
        XCTAssertFalse(BridgeFrameGuard.allows(isMainFrame: true, scheme: "capacitor", host: "localhost.evil", port: 0, appOrigins: app))
        XCTAssertFalse(BridgeFrameGuard.allows(isMainFrame: true, scheme: "capacitor", host: "localhost", port: 8080, appOrigins: app))
    }

    func testDefaultPortsMatchTheirOmittedForm() {
        let https = [URL(string: "https://localhost")!]
        XCTAssertTrue(BridgeFrameGuard.allows(isMainFrame: true, scheme: "https", host: "localhost", port: 0, appOrigins: https))
        XCTAssertTrue(BridgeFrameGuard.allows(isMainFrame: true, scheme: "https", host: "localhost", port: 443, appOrigins: https))
        let explicit = [URL(string: "https://localhost:443/app/")!]
        XCTAssertTrue(BridgeFrameGuard.allows(isMainFrame: true, scheme: "https", host: "localhost", port: 0, appOrigins: explicit))
        XCTAssertFalse(BridgeFrameGuard.allows(isMainFrame: true, scheme: "http", host: "localhost", port: 443, appOrigins: https))
    }

    func testAnyOfSeveralAppOriginsMatches() {
        let origins = [URL(string: "capacitor://localhost")!, URL(string: "http://192.168.1.2:3000")!]
        XCTAssertTrue(BridgeFrameGuard.allows(isMainFrame: true, scheme: "http", host: "192.168.1.2", port: 3000, appOrigins: origins))
        XCTAssertFalse(BridgeFrameGuard.allows(isMainFrame: true, scheme: "http", host: "192.168.1.2", port: 3001, appOrigins: origins))
    }

    func testNoAppOriginsAllowsNothing() {
        XCTAssertFalse(BridgeFrameGuard.allows(isMainFrame: true, scheme: "capacitor", host: "localhost", port: 0, appOrigins: []))
        // A URL with no host is never an origin.
        XCTAssertFalse(BridgeFrameGuard.allows(isMainFrame: true, scheme: "capacitor", host: "localhost", port: 0, appOrigins: [URL(string: "capacitor:")!]))
    }

    func testTheHandlerNameIsCapacitors() {
        XCTAssertEqual(BridgeFrameGuard.handlerName, "bridge")
    }
}
