// The background path a lock-screen answer may take to the hub without opening the app. A later release provides
// it; v1.0 has none, so every answer waits in the queue for the web app and the notification asks the
// person to open Pill.

import Foundation

public protocol QuickApproveTransport {
    /// Offers one answer to the hub; true only when the hub has it.
    func send(askId: String, value: String) async -> Bool
}

public enum QuickApprove {
    /// Nil until a transport exists, which reads as "not sent".
    public static var transport: QuickApproveTransport?
}
