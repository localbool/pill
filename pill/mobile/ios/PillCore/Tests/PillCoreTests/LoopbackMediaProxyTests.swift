import Foundation
@testable import PillCore
import XCTest

#if canImport(Darwin)
import Darwin
#elseif canImport(Glibc)
import Glibc
#endif

/// A connection held in memory: what the engine wrote, whether it was closed (gracefully, after a whole answer) or
/// aborted (cut at once), and (when `holdWrites`) write completions the test releases itself, to play a player that
/// does not read.
private final class FakeConnection: MediaProxyConnection {
    var written = Data()
    var closed = false
    var aborted = false
    var resumed = 0
    var holdWrites = false
    var held: [(Bool) -> Void] = []

    func write(_ data: Data, completion: @escaping (Bool) -> Void) {
        written.append(data)
        if holdWrites {
            held.append(completion)
        } else {
            completion(true)
        }
    }

    func close() { closed = true }
    func abort() { aborted = true }
    func resumeReading() { resumed += 1 }

    var text: String { String(decoding: written, as: UTF8.self) }

    /// The HTTP head written so far, and the body after it.
    var head: String {
        guard let range = written.range(of: Data("\r\n\r\n".utf8)) else { return text }
        return String(decoding: written[..<range.lowerBound], as: UTF8.self)
    }

    var body: Data {
        guard let range = written.range(of: Data("\r\n\r\n".utf8)) else { return Data() }
        return written[range.upperBound...]
    }
}

private let token = String(repeating: "ab", count: 32)
private let mask: [UInt8] = [0x12, 0x34, 0x56, 0x78]

final class LoopbackMediaProxyTests: XCTestCase {
    private let queue = DispatchQueue(label: "test.media-proxy")
    private var engine: MediaProxyEngine!

    private func make(_ edit: (inout MediaProxyEngine.Config) -> Void = { _ in }) {
        var config = MediaProxyEngine.Config()
        edit(&config)
        engine = MediaProxyEngine(token: token, config: config, queue: queue)
    }

    override func setUp() {
        super.setUp()
        make()
    }

    /// Runs on the engine's queue, then lets the write completions it queued run too.
    @discardableResult
    private func on<T>(_ body: () -> T) -> T {
        let value = queue.sync(execute: body)
        queue.sync {}
        return value
    }

    private func connect(_ request: String) -> (FakeConnection, Int) {
        let io = FakeConnection()
        let id = on { engine.accept(io)! }
        on { _ = engine.received(id, Data(request.utf8)) }
        return (io, id)
    }

    private func get(_ path: String, range: String? = nil, method: String = "GET", t: String? = token) -> (FakeConnection, Int) {
        var target = path
        if let t { target += "?t=\(t)" }
        var request = "\(method) \(target) HTTP/1.1\r\nHost: 127.0.0.1\r\n"
        if let range { request += "Range: \(range)\r\n" }
        return connect(request + "\r\n")
    }

    // MARK: Bridge helpers

    private func openBridge(key: String = "dGhlIHNhbXBsZSBub25jZQ==") -> (FakeConnection, Int) {
        connect("GET /bridge?t=\(token) HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: keep-alive, Upgrade\r\nSec-WebSocket-Key: \(key)\r\nSec-WebSocket-Version: 13\r\n\r\n")
    }

    private func send(_ bridge: Int, text: String) {
        on { _ = engine.received(bridge, WebSocket.frame(opcode: WebSocket.text, payload: Data(text.utf8), mask: mask)) }
    }

    private func send(_ bridge: Int, chunk reqId: UInt32, _ bytes: [UInt8]) {
        var payload = Data([UInt8(reqId >> 24), UInt8((reqId >> 16) & 0xFF), UInt8((reqId >> 8) & 0xFF), UInt8(reqId & 0xFF)])
        payload.append(contentsOf: bytes)
        on { _ = engine.received(bridge, WebSocket.frame(opcode: WebSocket.binary, payload: payload, mask: mask)) }
    }

    private func register(_ bridge: Int, _ streamId: String = "s1", size: UInt64, mime: String = "video/mp4") {
        send(bridge, text: "{\"op\":\"register\",\"streamId\":\"\(streamId)\",\"size\":\(size),\"mime\":\"\(mime)\"}")
    }

    /// The server's frames after the 101 answer, decoded (server frames are unmasked).
    private func frames(_ io: FakeConnection) -> [(UInt8, Data)] {
        var bytes = [UInt8](io.body)
        var out: [(UInt8, Data)] = []
        while bytes.count >= 2 {
            let opcode = bytes[0] & 0x0F
            var length = Int(bytes[1] & 0x7F)
            var header = 2
            if length == 126 {
                length = Int(bytes[2]) << 8 | Int(bytes[3])
                header = 4
            } else if length == 127 {
                length = 0
                for i in 0..<8 { length = length << 8 | Int(bytes[2 + i]) }
                header = 10
            }
            guard bytes.count >= header + length else { break }
            out.append((opcode, Data(bytes[header..<(header + length)])))
            bytes.removeFirst(header + length)
        }
        return out
    }

    private func texts(_ io: FakeConnection) -> [String] {
        frames(io).filter { $0.0 == WebSocket.text }.map { String(decoding: $0.1, as: UTF8.self) }
    }

    // MARK: Range parsing

    func testRangeTable() {
        let size: UInt64 = 1000
        XCTAssertEqual(MediaRange.parse("bytes=0-1", size: size), .partial(start: 0, end: 1))
        XCTAssertEqual(MediaRange.parse("bytes=0-", size: size), .partial(start: 0, end: 999))
        XCTAssertEqual(MediaRange.parse("bytes=100-", size: size), .partial(start: 100, end: 999))
        XCTAssertEqual(MediaRange.parse("bytes=-500", size: size), .partial(start: 500, end: 999))
        XCTAssertEqual(MediaRange.parse("bytes=-0", size: size), .unsatisfiable)
        XCTAssertEqual(MediaRange.parse("bytes=5-2", size: size), .unsatisfiable)
        XCTAssertEqual(MediaRange.parse("bytes=1000-", size: size), .unsatisfiable)
        XCTAssertEqual(MediaRange.parse("bytes=1000-1001", size: size), .unsatisfiable)
        XCTAssertEqual(MediaRange.parse("bytes=0-99999999999", size: size), .partial(start: 0, end: 999))
        XCTAssertEqual(MediaRange.parse("bytes=-99999999999", size: size), .partial(start: 0, end: 999))
        XCTAssertEqual(MediaRange.parse("bytes=10-19, 30-39", size: size), .partial(start: 10, end: 19))
        XCTAssertEqual(MediaRange.parse(" BYTES=7-8 ", size: size), .partial(start: 7, end: 8))
        XCTAssertEqual(MediaRange.parse("items=0-1", size: size), .full)
        XCTAssertEqual(MediaRange.parse("bytes=abc", size: size), .unsatisfiable)
        XCTAssertEqual(MediaRange.parse("bytes=-", size: size), .unsatisfiable)
        XCTAssertEqual(MediaRange.parse("bytes=+1-2", size: size), .unsatisfiable)
        XCTAssertEqual(MediaRange.parse("bytes=", size: size), .unsatisfiable)
        XCTAssertEqual(MediaRange.parse("bytes=0-99999999999999999999", size: size), .unsatisfiable)
        XCTAssertEqual(MediaRange.parse("bytes=0-1", size: 0), .unsatisfiable)
        XCTAssertEqual(MediaRange.parse("bytes=-5", size: 0), .unsatisfiable)
    }

    // MARK: WebSocket codec

    func testAcceptKeyMatchesTheRFCSample() {
        XCTAssertEqual(WebSocket.acceptKey("dGhlIHNhbXBsZSBub25jZQ=="), "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=")
    }

    func testDecoderReadsMaskedFramesOfEveryLengthForm() {
        for count in [0, 5, 125, 126, 300, 65535, 70000] {
            var decoder = WebSocketDecoder(maxMessage: 1 << 20)
            let payload = Data((0..<count).map { UInt8($0 & 0xFF) })
            let frame = WebSocket.frame(opcode: WebSocket.binary, payload: payload, mask: mask)
            if count >= 126 { XCTAssertEqual(frame[1] & 0x7F, count > 0xFFFF ? 127 : 126) }
            // Byte at a time: nothing until the whole frame is there.
            for byte in frame.dropLast() {
                decoder.append(Data([byte]))
                XCTAssertNil(decoder.next())
            }
            decoder.append(Data([frame.last!]))
            XCTAssertEqual(decoder.next(), .binary(payload), "length \(count)")
            XCTAssertNil(decoder.next())
        }
    }

    func testDecoderAssemblesFragmentsAroundAPing() {
        var decoder = WebSocketDecoder(maxMessage: 1 << 20)
        decoder.append(WebSocket.frame(opcode: WebSocket.text, payload: Data("hel".utf8), mask: mask, fin: false))
        decoder.append(WebSocket.frame(opcode: WebSocket.ping, payload: Data("p".utf8), mask: mask))
        decoder.append(WebSocket.frame(opcode: 0x0, payload: Data("lo".utf8), mask: mask, fin: false))
        decoder.append(WebSocket.frame(opcode: 0x0, payload: Data("!".utf8), mask: mask))
        XCTAssertEqual(decoder.next(), .ping(Data("p".utf8)))
        XCTAssertEqual(decoder.next(), .text(Data("hello!".utf8)))
        XCTAssertNil(decoder.next())
    }

    func testDecoderRefusesProtocolErrors() {
        func first(_ data: Data, max: Int = 1 << 20) -> WebSocketDecoder.Event? {
            var decoder = WebSocketDecoder(maxMessage: max)
            decoder.append(data)
            return decoder.next()
        }
        // Unmasked.
        XCTAssertEqual(first(WebSocket.frame(opcode: WebSocket.text, payload: Data("x".utf8))), .failure(1002))
        // RSV bit.
        var rsv = WebSocket.frame(opcode: WebSocket.text, payload: Data("x".utf8), mask: mask)
        rsv[0] |= 0x40
        XCTAssertEqual(first(rsv), .failure(1002))
        // Unknown opcode, fragmented control frame, a continuation with nothing open, a new message inside one.
        XCTAssertEqual(first(WebSocket.frame(opcode: 0x3, payload: Data(), mask: mask)), .failure(1002))
        XCTAssertEqual(first(WebSocket.frame(opcode: WebSocket.ping, payload: Data(), mask: mask, fin: false)), .failure(1002))
        XCTAssertEqual(first(WebSocket.frame(opcode: 0x0, payload: Data("x".utf8), mask: mask)), .failure(1002))
        var open = WebSocket.frame(opcode: WebSocket.text, payload: Data("a".utf8), mask: mask, fin: false)
        open.append(WebSocket.frame(opcode: WebSocket.text, payload: Data("b".utf8), mask: mask))
        XCTAssertEqual(first(open), .failure(1002))
        // 64-bit length with its top bit set.
        XCTAssertEqual(first(Data([0x82, 0xFF, 0x80, 0, 0, 0, 0, 0, 0, 0])), .failure(1002))
        // Too big.
        XCTAssertEqual(first(WebSocket.frame(opcode: WebSocket.binary, payload: Data(count: 200), mask: mask), max: 100), .failure(1009))
    }

    // MARK: HTTP

    func testTokenIsCheckedFirst() {
        for t in [nil, "", "00", String(repeating: "ab", count: 31) + "ac", token + "00"] as [String?] {
            let (io, _) = get("/m/s1", t: t)
            XCTAssertTrue(io.text.hasPrefix("HTTP/1.1 403 Forbidden\r\n"), "\(String(describing: t))")
            XCTAssertTrue(io.closed)
        }
        let (unknown, _) = get("/nope", t: "bad")
        XCTAssertTrue(unknown.text.hasPrefix("HTTP/1.1 403 "))
        let (bridge, _) = connect("GET /bridge?t=bad HTTP/1.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: x\r\nSec-WebSocket-Version: 13\r\n\r\n")
        XCTAssertTrue(bridge.text.hasPrefix("HTTP/1.1 403 "))
        XCTAssertFalse(on { engine.hasBridge })
    }

    func testUnknownStreamsPathsAndMethods() {
        XCTAssertTrue(get("/m/missing").0.text.hasPrefix("HTTP/1.1 404 Not Found\r\n"))
        XCTAssertTrue(get("/other").0.text.hasPrefix("HTTP/1.1 404 "))
        XCTAssertTrue(get("/m/").0.text.hasPrefix("HTTP/1.1 404 "))
        let (bridge, b) = openBridge()
        _ = bridge
        register(b, size: 10)
        let post = get("/m/s1", method: "POST").0
        XCTAssertTrue(post.text.hasPrefix("HTTP/1.1 405 Method Not Allowed\r\n"))
        XCTAssertTrue(post.text.contains("Allow: GET, HEAD\r\n"))
        XCTAssertTrue(connect("garbage\r\n\r\n").0.text.hasPrefix("HTTP/1.1 400 "))
    }

    func testHeadAnswersAtOnce() {
        let (_, b) = openBridge()
        register(b, size: 123456, mime: "video/mp4")
        let (io, _) = get("/m/s1", range: "bytes=0-1", method: "HEAD")
        XCTAssertEqual(io.text, "HTTP/1.1 200 OK\r\nContent-Type: video/mp4\r\nContent-Length: 123456\r\nAccept-Ranges: bytes\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nContent-Security-Policy: sandbox\r\nConnection: close\r\n\r\n")
        XCTAssertTrue(io.closed)
    }

    func testTheHandshakeAnswer() {
        let (io, _) = openBridge()
        XCTAssertEqual(io.text, "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n\r\n")
        XCTAssertFalse(io.closed)
        let (bad, _) = connect("GET /bridge?t=\(token) HTTP/1.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 12\r\nSec-WebSocket-Key: x\r\n\r\n")
        XCTAssertTrue(bad.text.hasPrefix("HTTP/1.1 400 "))
    }

    func testTwoByteProbeStreamsExactlyTwoBytes() {
        let (bridge, b) = openBridge()
        register(b, size: 123456)
        let (player, _) = get("/m/s1", range: "bytes=0-1")
        XCTAssertEqual(texts(bridge), ["{\"op\":\"range\",\"reqId\":1,\"streamId\":\"s1\",\"start\":0,\"end\":1}"])
        XCTAssertTrue(player.written.isEmpty, "headers wait for the first byte")
        send(b, chunk: 1, [0xAA, 0xBB, 0xCC])
        XCTAssertEqual(player.head, "HTTP/1.1 206 Partial Content\r\nContent-Type: video/mp4\r\nContent-Length: 2\r\nContent-Range: bytes 0-1/123456\r\nAccept-Ranges: bytes\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nContent-Security-Policy: sandbox\r\nConnection: close")
        XCTAssertEqual(player.body, Data([0xAA, 0xBB]))
        XCTAssertTrue(player.closed)
        XCTAssertFalse(player.aborted, "a whole answer is flushed, never cut")
        XCTAssertEqual(on { engine.activeRequestCount }, 0)
    }

    func testOpenEndedAndSuffixRangesStreamInChunks() {
        let (bridge, b) = openBridge()
        register(b, size: 1000)
        let (open, _) = get("/m/s1", range: "bytes=990-")
        let (tail, _) = get("/m/s1", range: "bytes=-4")
        XCTAssertEqual(texts(bridge), [
            "{\"op\":\"range\",\"reqId\":1,\"streamId\":\"s1\",\"start\":990,\"end\":999}",
            "{\"op\":\"range\",\"reqId\":2,\"streamId\":\"s1\",\"start\":996,\"end\":999}",
        ])
        send(b, chunk: 2, [1, 2])
        send(b, chunk: 1, Array(0..<6))
        send(b, chunk: 2, [3, 4])
        send(b, chunk: 1, Array(6..<10))
        XCTAssertTrue(open.head.contains("Content-Range: bytes 990-999/1000\r\nAccept"))
        XCTAssertTrue(open.head.contains("Content-Length: 10\r\n"))
        XCTAssertEqual(open.body, Data(Array(0..<10)))
        XCTAssertTrue(tail.head.contains("Content-Range: bytes 996-999/1000"))
        XCTAssertEqual(tail.body, Data([1, 2, 3, 4]))
        XCTAssertTrue(open.closed && tail.closed)
        XCTAssertFalse(open.aborted || tail.aborted)
    }

    func testWholeStreamIs200() {
        let (bridge, b) = openBridge()
        register(b, size: 3, mime: "audio/mpeg")
        let (player, _) = get("/m/s1")
        XCTAssertEqual(texts(bridge).last, "{\"op\":\"range\",\"reqId\":1,\"streamId\":\"s1\",\"start\":0,\"end\":2}")
        send(b, chunk: 1, [7, 8, 9])
        XCTAssertTrue(player.head.hasPrefix("HTTP/1.1 200 OK\r\nContent-Type: audio/mpeg\r\nContent-Length: 3\r\nAccept-Ranges: bytes"))
        XCTAssertFalse(player.head.contains("Content-Range"))
        XCTAssertEqual(player.body, Data([7, 8, 9]))
        // An empty stream answers without asking the page.
        register(b, "empty", size: 0)
        let (empty, _) = get("/m/empty")
        XCTAssertTrue(empty.text.hasPrefix("HTTP/1.1 200 OK\r\n"))
        XCTAssertTrue(empty.text.contains("Content-Length: 0\r\n"))
        XCTAssertEqual(texts(bridge).count, 1)
    }

    func testUnsatisfiableIs416() {
        let (bridge, b) = openBridge()
        register(b, size: 1000)
        let (io, _) = get("/m/s1", range: "bytes=1000-")
        XCTAssertEqual(io.text, "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */1000\r\nContent-Length: 0\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n")
        XCTAssertTrue(get("/m/s1", range: "bytes=5-2").0.text.hasPrefix("HTTP/1.1 416 "))
        XCTAssertTrue(texts(bridge).isEmpty)
    }

    func testErrorAndEndOps() {
        let (_, b) = openBridge()
        register(b, size: 1000)
        let (a, _) = get("/m/s1", range: "bytes=0-9")
        let (c, _) = get("/m/s1", range: "bytes=0-9")
        let (d, _) = get("/m/s1", range: "bytes=0-9")
        let (e, _) = get("/m/s1", range: "bytes=0-9")
        send(b, text: "{\"op\":\"error\",\"reqId\":1,\"status\":404,\"message\":\"gone\"}")
        send(b, text: "{\"op\":\"error\",\"reqId\":2,\"status\":200,\"message\":\"x\"}")
        send(b, text: "{\"op\":\"end\",\"reqId\":3}")
        send(b, chunk: 4, [1, 2, 3])
        send(b, text: "{\"op\":\"end\",\"reqId\":4}")
        XCTAssertTrue(a.text.hasPrefix("HTTP/1.1 404 Not Found\r\n"))
        XCTAssertFalse(a.text.contains("gone"))
        XCTAssertTrue(c.text.hasPrefix("HTTP/1.1 502 Bad Gateway\r\n"))
        XCTAssertTrue(d.text.hasPrefix("HTTP/1.1 502 Bad Gateway\r\n"))
        // Some bytes sent, then `end`: the connection is cut short of its Content-Length.
        XCTAssertTrue(e.head.hasPrefix("HTTP/1.1 206 "))
        XCTAssertEqual(e.body, Data([1, 2, 3]))
        XCTAssertTrue(a.closed && c.closed && d.closed && e.closed)
        // The page's own end: what was queued still reaches the player (closed, not cut).
        XCTAssertFalse(a.aborted || c.aborted || d.aborted || e.aborted)
        XCTAssertEqual(on { engine.activeRequestCount }, 0)
        // Malformed and unknown ops are ignored, not fatal.
        send(b, text: "not json")
        send(b, text: "{\"op\":\"fly\"}")
        XCTAssertTrue(on { engine.hasBridge })
    }

    func testNoBridgeIs503AndTheRequestCapHolds() {
        make { $0.maxActiveRequests = 2 }
        // Registered by a bridge that then left: registrations stay, but nobody can serve.
        let (_, b) = openBridge()
        register(b, size: 100)
        XCTAssertTrue(get("/m/s1").0.text.isEmpty)
        XCTAssertTrue(get("/m/s1").0.text.isEmpty)
        XCTAssertTrue(get("/m/s1").0.text.hasPrefix("HTTP/1.1 503 "), "over the request cap")
        on { engine.closed(b) }
        XCTAssertTrue(get("/m/s1").0.text.hasPrefix("HTTP/1.1 503 Service Unavailable\r\n"))
        XCTAssertEqual(on { engine.registeredStreams }, ["s1"])
    }

    func testCancelIsSentTheMomentThePlayerHangsUp() {
        let (bridge, b) = openBridge()
        register(b, size: 1000)
        let (player, p) = get("/m/s1", range: "bytes=0-")
        send(b, chunk: 1, [1, 2, 3])
        on { engine.closed(p) }
        XCTAssertEqual(texts(bridge).last, "{\"op\":\"cancel\",\"reqId\":1}")
        XCTAssertTrue(player.aborted)
        XCTAssertEqual(on { engine.activeRequestCount }, 0)
        // Late chunks for it are dropped.
        send(b, chunk: 1, [4, 5])
        XCTAssertEqual(player.body, Data([1, 2, 3]))
        // A player that hangs up before any byte is told too.
        let (_, q) = get("/m/s1", range: "bytes=0-1")
        on { engine.closed(q) }
        XCTAssertEqual(texts(bridge).last, "{\"op\":\"cancel\",\"reqId\":2}")
    }

    func testAFailedWriteCountsAsAHangUp() {
        final class Broken: MediaProxyConnection {
            var closed = false
            var aborted = false
            func write(_ data: Data, completion: @escaping (Bool) -> Void) { completion(false) }
            func close() { closed = true }
            func abort() { aborted = true }
            func resumeReading() {}
        }
        let (bridge, b) = openBridge()
        register(b, size: 1000)
        let broken = Broken()
        let id = on { engine.accept(broken)! }
        on { _ = engine.received(id, Data("GET /m/s1?t=\(token) HTTP/1.1\r\nRange: bytes=0-\r\n\r\n".utf8)) }
        send(b, chunk: 1, [1])
        XCTAssertEqual(texts(bridge).last, "{\"op\":\"cancel\",\"reqId\":1}")
        XCTAssertTrue(broken.aborted)
    }

    func testANewBridgeReplacesTheOldAndFailsWhatItServed() {
        let (old, o) = openBridge()
        register(o, size: 1000)
        let (waiting, _) = get("/m/s1", range: "bytes=0-1")
        let (midway, _) = get("/m/s1", range: "bytes=0-9")
        send(o, chunk: 2, [1, 2])
        let (fresh, f) = openBridge(key: "AQIDBAUGBwgJCgsMDQ4PEA==")
        XCTAssertTrue(old.aborted)
        XCTAssertEqual(frames(old).last?.0, WebSocket.close)
        XCTAssertTrue(waiting.text.hasPrefix("HTTP/1.1 502 "))
        XCTAssertTrue(waiting.closed)
        XCTAssertTrue(midway.aborted)
        XCTAssertEqual(midway.body, Data([1, 2]))
        XCTAssertTrue(texts(fresh).isEmpty, "no cancel to the new page for what the old one served")
        // Registrations stay; the new bridge serves the next request.
        let (next, _) = get("/m/s1", range: "bytes=5-5")
        XCTAssertEqual(texts(fresh), ["{\"op\":\"range\",\"reqId\":3,\"streamId\":\"s1\",\"start\":5,\"end\":5}"])
        send(f, chunk: 3, [42])
        XCTAssertEqual(next.body, Data([42]))
    }

    func testPingCloseAndProtocolErrorsOnTheBridge() {
        let (bridge, b) = openBridge()
        on { _ = engine.received(b, WebSocket.frame(opcode: WebSocket.ping, payload: Data("hi".utf8), mask: mask)) }
        XCTAssertEqual(frames(bridge).last?.0, WebSocket.pong)
        XCTAssertEqual(frames(bridge).last?.1, Data("hi".utf8))
        on { _ = engine.received(b, WebSocket.frame(opcode: WebSocket.close, payload: Data([0x03, 0xE8, 0x41]), mask: mask)) }
        XCTAssertEqual(frames(bridge).last?.0, WebSocket.close)
        XCTAssertEqual(frames(bridge).last?.1, Data([0x03, 0xE8]))
        XCTAssertTrue(bridge.closed)
        XCTAssertFalse(on { engine.hasBridge })

        let (other, o) = openBridge()
        on { _ = engine.received(o, WebSocket.frame(opcode: WebSocket.text, payload: Data("{}".utf8))) }
        XCTAssertEqual(frames(other).last?.1, Data([0x03, 0xEA]), "unmasked: 1002")
        XCTAssertTrue(other.closed)
    }

    func testFragmentedRegisterAndSplitReads() {
        let (bridge, b) = openBridge()
        var data = WebSocket.frame(opcode: WebSocket.text, payload: Data("{\"op\":\"register\",".utf8), mask: mask, fin: false)
        data.append(WebSocket.frame(opcode: 0x0, payload: Data("\"streamId\":\"s9\",\"size\":5}".utf8), mask: mask))
        for byte in data { on { _ = engine.received(b, Data([byte])) } }
        XCTAssertEqual(on { engine.registeredStreams }, ["s9"])
        let (player, _) = get("/m/s9", range: "bytes=0-1")
        XCTAssertEqual(texts(bridge).count, 1)
        send(b, chunk: 1, [5, 6])
        XCTAssertTrue(player.head.contains("Content-Type: application/octet-stream\r\n"))
    }

    func testStreamCapEvictsTheOldestAndCancelsItsRequests() {
        make { $0.maxStreams = 2 }
        let (bridge, b) = openBridge()
        register(b, "a", size: 10)
        register(b, "b", size: 10)
        let (player, _) = get("/m/a", range: "bytes=0-1")
        register(b, "a", size: 10) // refreshed: now newest
        register(b, "c", size: 10) // evicts b
        XCTAssertEqual(on { engine.registeredStreams }, ["a", "c"])
        register(b, "d", size: 10) // evicts a, failing its request
        XCTAssertEqual(on { engine.registeredStreams }, ["c", "d"])
        XCTAssertTrue(player.text.hasPrefix("HTTP/1.1 502 "))
        XCTAssertEqual(texts(bridge).last, "{\"op\":\"cancel\",\"reqId\":1}")
        send(b, text: "{\"op\":\"unregister\",\"streamId\":\"c\"}")
        XCTAssertEqual(on { engine.registeredStreams }, ["d"])
        XCTAssertTrue(get("/m/c").0.text.hasPrefix("HTTP/1.1 404 "))
    }

    func testRegisterRefusesBadValues() {
        let (_, b) = openBridge()
        send(b, text: "{\"op\":\"register\",\"streamId\":\"bad id\",\"size\":5}")
        send(b, text: "{\"op\":\"register\",\"streamId\":\"neg\",\"size\":-1}")
        send(b, text: "{\"op\":\"register\",\"streamId\":\"frac\",\"size\":1.5}")
        send(b, text: "{\"op\":\"register\",\"streamId\":\"\(String(repeating: "x", count: 129))\",\"size\":5}")
        send(b, text: "{\"op\":\"register\",\"streamId\":\"inj\",\"size\":5,\"mime\":\"video/mp4\\r\\nSet-Cookie: x\"}")
        XCTAssertEqual(on { engine.registeredStreams }, ["inj"])
        let (player, _) = get("/m/inj", method: "HEAD")
        XCTAssertTrue(player.text.contains("Content-Type: application/octet-stream\r\n"))
        XCTAssertFalse(player.text.contains("Set-Cookie"))
    }

    func testAStalledPlayerPausesTheBridgeThenIsCutOff() {
        make {
            $0.highWater = 8
            $0.stallTimeout = 0.2
        }
        let (bridge, b) = openBridge()
        register(b, size: 1000)
        let (player, _) = get("/m/s1", range: "bytes=0-")
        player.holdWrites = true
        // The first chunk (with the head) goes over the mark: the bridge stops reading.
        let paused = on { engine.received(b, WebSocket.frame(opcode: WebSocket.binary, payload: Data([0, 0, 0, 1] + Array(repeating: 9, count: 20)), mask: mask)) }
        XCTAssertFalse(paused)
        // Released writes resume it.
        on { player.held.forEach { $0(true) }; player.held = [] }
        on {}
        XCTAssertEqual(bridge.resumed, 1)
        // Stalls again; nobody reads: after the timeout it is cut off, cancelled, and the bridge reads again.
        XCTAssertFalse(on { engine.received(b, WebSocket.frame(opcode: WebSocket.binary, payload: Data([0, 0, 0, 1] + Array(repeating: 9, count: 20)), mask: mask)) })
        let stalled = expectation(description: "stall")
        queue.asyncAfter(deadline: .now() + 0.5) { stalled.fulfill() }
        wait(for: [stalled], timeout: 5)
        on {}
        XCTAssertTrue(player.aborted)
        XCTAssertFalse(player.closed)
        XCTAssertEqual(texts(bridge).last, "{\"op\":\"cancel\",\"reqId\":1}")
        XCTAssertEqual(bridge.resumed, 2)
    }

    func testANewRangeReleasesAStalledOneAtOnce() {
        make {
            $0.highWater = 8
            $0.stallTimeout = 60
        }
        let (bridge, b) = openBridge()
        register(b, size: 1000)
        let (stalled, _) = get("/m/s1", range: "bytes=0-")
        stalled.holdWrites = true
        XCTAssertFalse(on { engine.received(b, WebSocket.frame(opcode: WebSocket.binary, payload: Data([0, 0, 0, 1] + Array(repeating: 9, count: 20)), mask: mask)) })
        XCTAssertEqual(bridge.resumed, 0)
        // The `moov` read at the end arrives while the bridge waits on the player that does not read.
        let (tail, _) = get("/m/s1", range: "bytes=-4")
        XCTAssertEqual(Array(texts(bridge).suffix(2)), [
            "{\"op\":\"range\",\"reqId\":2,\"streamId\":\"s1\",\"start\":996,\"end\":999}",
            "{\"op\":\"cancel\",\"reqId\":1}",
        ])
        XCTAssertTrue(stalled.aborted)
        XCTAssertEqual(bridge.resumed, 1, "the bridge reads again at once, not after the stall timeout")
        XCTAssertEqual(on { engine.activeRequestCount }, 1)
        send(b, chunk: 2, [1, 2, 3, 4])
        XCTAssertEqual(tail.body, Data([1, 2, 3, 4]))
        XCTAssertTrue(tail.closed)
        // A new range with nothing stalled cancels nothing.
        let (other, _) = get("/m/s1", range: "bytes=0-0")
        XCTAssertEqual(texts(bridge).last, "{\"op\":\"range\",\"reqId\":3,\"streamId\":\"s1\",\"start\":0,\"end\":0}")
        XCTAssertFalse(other.aborted)
    }

    func testStreamIdsMatchByteForByte() {
        let (bridge, b) = openBridge()
        register(b, "K", size: 10)
        // U+212A KELVIN SIGN is canonically equivalent to "K" (`String ==` says equal), but it is not the stream.
        let (kelvin, _) = get("/m/\u{212A}", range: "bytes=0-1")
        XCTAssertTrue(kelvin.text.hasPrefix("HTTP/1.1 404 "))
        let (kelvinHead, _) = get("/m/\u{212A}", method: "HEAD")
        XCTAssertTrue(kelvinHead.text.hasPrefix("HTTP/1.1 404 "))
        XCTAssertTrue(texts(bridge).isEmpty)
        send(b, text: "{\"op\":\"unregister\",\"streamId\":\"\u{212A}\"}")
        XCTAssertEqual(on { engine.registeredStreams }, ["K"])
        let (plain, _) = get("/m/K", range: "bytes=0-1")
        XCTAssertEqual(texts(bridge), ["{\"op\":\"range\",\"reqId\":1,\"streamId\":\"K\",\"start\":0,\"end\":1}"])
        send(b, chunk: 1, [7, 8])
        XCTAssertEqual(plain.body, Data([7, 8]))
    }

    func testOversizedAndSlowHeads() {
        make {
            $0.maxHeaderBytes = 64
            $0.headerTimeout = 0.1
        }
        let (big, _) = connect("GET /m/s1?t=\(token) HTTP/1.1\r\nX: \(String(repeating: "y", count: 100))")
        XCTAssertTrue(big.text.hasPrefix("HTTP/1.1 431 "))
        let (slow, _) = connect("GET /m/s1")
        let late = expectation(description: "timeout")
        queue.asyncAfter(deadline: .now() + 0.3) { late.fulfill() }
        wait(for: [late], timeout: 5)
        XCTAssertTrue(slow.aborted)
        XCTAssertTrue(slow.written.isEmpty)
    }

    func testConnectionCap() {
        make { $0.maxConnections = 2 }
        let ids = on { (0..<3).map { _ in engine.accept(FakeConnection()) } }
        XCTAssertNotNil(ids[0])
        XCTAssertNotNil(ids[1])
        XCTAssertNil(ids[2])
    }

    func testTokenIsFreshHex() {
        let a = MediaProxyToken.generate()
        let b = MediaProxyToken.generate()
        XCTAssertEqual(a.count, 64)
        XCTAssertTrue(a.allSatisfy { "0123456789abcdef".contains($0) })
        XCTAssertNotEqual(a, b)
    }
}

#if canImport(Network)
/// The real listener on 127.0.0.1, with a blocking socket client (macOS only).
final class LoopbackMediaProxySocketTests: XCTestCase {
    private func info(_ proxy: LoopbackMediaProxy) throws -> LoopbackMediaProxy.Info {
        let done = expectation(description: "info")
        var result: Result<LoopbackMediaProxy.Info, Error>?
        proxy.info {
            result = $0
            done.fulfill()
        }
        wait(for: [done], timeout: 5)
        return try XCTUnwrap(result).get()
    }

    private func dial(_ port: UInt16) throws -> Int32 {
        let fd = socket(AF_INET, SOCK_STREAM, 0)
        XCTAssertGreaterThanOrEqual(fd, 0)
        var timeout = timeval(tv_sec: 3, tv_usec: 0)
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
        var address = sockaddr_in()
        address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        address.sin_family = sa_family_t(AF_INET)
        address.sin_port = port.bigEndian
        address.sin_addr.s_addr = inet_addr("127.0.0.1")
        let status = withUnsafePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) }
        }
        XCTAssertEqual(status, 0)
        return fd
    }

    private func send(_ fd: Int32, _ data: Data) {
        data.withUnsafeBytes { _ = Darwin.send(fd, $0.baseAddress, data.count, 0) }
    }

    /// Reads until `count` bytes, EOF, or the timeout.
    private func read(_ fd: Int32, atLeast count: Int) -> Data {
        var out = Data()
        var buffer = [UInt8](repeating: 0, count: 65536)
        while out.count < count {
            let n = recv(fd, &buffer, buffer.count, 0)
            if n <= 0 { break }
            out.append(contentsOf: buffer[0..<n])
        }
        return out
    }

    private func readAll(_ fd: Int32) -> Data { read(fd, atLeast: Int.max) }

    func testOverARealSocket() throws {
        let proxy = LoopbackMediaProxy()
        let first = try info(proxy)
        let again = try info(proxy)
        XCTAssertEqual(first.port, again.port)
        XCTAssertEqual(first.token, again.token)
        XCTAssertEqual(first.token.count, 64)
        let port = first.port
        let token = first.token

        let denied = try dial(port)
        send(denied, Data("GET /m/x?t=bad HTTP/1.1\r\n\r\n".utf8))
        XCTAssertTrue(String(decoding: readAll(denied), as: UTF8.self).hasPrefix("HTTP/1.1 403 "))
        close(denied)

        let bridge = try dial(port)
        send(bridge, Data("GET /bridge?t=\(token) HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n".utf8))
        let handshake = String(decoding: read(bridge, atLeast: 129), as: UTF8.self)
        XCTAssertTrue(handshake.contains("Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n\r\n"))
        let mask: [UInt8] = [1, 2, 3, 4]
        send(bridge, WebSocket.frame(opcode: WebSocket.text, payload: Data("{\"op\":\"register\",\"streamId\":\"s1\",\"size\":100000,\"mime\":\"video/mp4\"}".utf8), mask: mask))

        let head = try dial(port)
        send(head, Data("HEAD /m/s1?t=\(token) HTTP/1.1\r\n\r\n".utf8))
        let headText = String(decoding: readAll(head), as: UTF8.self)
        XCTAssertTrue(headText.hasPrefix("HTTP/1.1 200 OK\r\n"))
        XCTAssertTrue(headText.contains("Content-Length: 100000\r\n"))
        close(head)

        let player = try dial(port)
        send(player, Data("GET /m/s1?t=\(token) HTTP/1.1\r\nRange: bytes=0-1\r\n\r\n".utf8))
        let rangeFrame = read(bridge, atLeast: 2 + 60)
        XCTAssertTrue(String(decoding: rangeFrame, as: UTF8.self).contains("{\"op\":\"range\",\"reqId\":1,\"streamId\":\"s1\",\"start\":0,\"end\":1}"))
        send(bridge, WebSocket.frame(opcode: WebSocket.binary, payload: Data([0, 0, 0, 1, 0xAA, 0xBB]), mask: mask))
        let answer = readAll(player)
        XCTAssertTrue(String(decoding: answer, as: UTF8.self).hasPrefix("HTTP/1.1 206 Partial Content\r\n"))
        XCTAssertTrue(String(decoding: answer, as: UTF8.self).contains("Content-Range: bytes 0-1/100000\r\n"))
        XCTAssertEqual(answer.suffix(2), Data([0xAA, 0xBB]))
        close(player)

        let quitter = try dial(port)
        send(quitter, Data("GET /m/s1?t=\(token) HTTP/1.1\r\nRange: bytes=99000-\r\n\r\n".utf8))
        XCTAssertTrue(String(decoding: read(bridge, atLeast: 2 + 60), as: UTF8.self).contains("\"reqId\":2"))
        close(quitter)
        let cancel = String(decoding: read(bridge, atLeast: 2 + 25), as: UTF8.self)
        XCTAssertTrue(cancel.contains("{\"op\":\"cancel\",\"reqId\":2}"))
        close(bridge)
    }

    /// A whole answer reaches a player that only starts reading after a pause longer than the old 2 s cut-off.
    func testASlowReaderGetsTheWholeAnswer() throws {
        var config = MediaProxyEngine.Config()
        // Keep the stall rule out of it: this is about the close after the last byte.
        config.highWater = 64 << 20
        let proxy = LoopbackMediaProxy(config: config)
        let started = try info(proxy)
        let (port, token) = (started.port, started.token)
        let size = 6 << 20
        let content = Data((0..<size).map { UInt8(truncatingIfNeeded: $0 &* 31) })

        let bridge = try dial(port)
        send(bridge, Data("GET /bridge?t=\(token) HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n".utf8))
        _ = read(bridge, atLeast: 129)
        let mask: [UInt8] = [9, 8, 7, 6]
        send(bridge, WebSocket.frame(opcode: WebSocket.text, payload: Data("{\"op\":\"register\",\"streamId\":\"big\",\"size\":\(size),\"mime\":\"video/mp4\"}".utf8), mask: mask))

        let player = try dial(port)
        send(player, Data("GET /m/big?t=\(token) HTTP/1.1\r\nRange: bytes=0-\r\n\r\n".utf8))
        XCTAssertTrue(String(decoding: read(bridge, atLeast: 2 + 60), as: UTF8.self).contains("\"reqId\":1"))
        // The page sends every byte at once, on its own thread (the sends may block while the proxy catches up).
        let fed = expectation(description: "fed")
        DispatchQueue.global().async {
            var offset = 0
            while offset < size {
                let end = min(offset + (256 << 10), size)
                var payload = Data([0, 0, 0, 1])
                payload.append(content[offset..<end])
                self.send(bridge, WebSocket.frame(opcode: WebSocket.binary, payload: payload, mask: mask))
                offset = end
            }
            fed.fulfill()
        }
        // The player waits before reading anything.
        Thread.sleep(forTimeInterval: 3)
        let answer = readAll(player)
        wait(for: [fed], timeout: 10)
        guard let split = answer.range(of: Data("\r\n\r\n".utf8)) else { return XCTFail("no head") }
        let head = String(decoding: answer[..<split.lowerBound], as: UTF8.self)
        XCTAssertTrue(head.hasPrefix("HTTP/1.1 206 Partial Content\r\n"))
        XCTAssertTrue(head.contains("Content-Length: \(size)\r\n"))
        XCTAssertEqual(answer.count - split.upperBound, size)
        XCTAssertEqual(answer[split.upperBound...], content)
        close(player)
        close(bridge)
    }
}
#endif
