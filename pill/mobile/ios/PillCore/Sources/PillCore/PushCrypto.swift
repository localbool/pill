// `pill.push.v1`: the zero-knowledge push envelope, as the device opens it. The hub seals each notification to the
// device's X25519 push key; APNs and the pill.link relay carry only ciphertext. `platform/pushCrypto.ts` in the web
// client is the reference, and `pill/mobile/test-vectors/push-e2e-vectors.json` pins both byte for byte.
//
//   envelope = 0x01 || eph_pk (32) || nonce (12) || AES-256-GCM(key, nonce, aad = info, utf8(json)) (ct || 16-byte tag)
//   shared   = X25519(device_sk, eph_pk)            all-zero refused
//   salt     = SHA-256(eph_pk || device_pk)
//   info     = "pill.push.v1\0" || hub_id || "\0" || device_id
//   key      = HKDF-SHA256(shared, salt, info, 32)
//   key id   = hex(SHA-256("pill.push.keyid.v1\0" || device_pk)[0..8])

import Foundation
#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif

/// Why an envelope was refused; the same reasons, in the same order of checking, as the TS reference.
public enum PushCryptoError: Error, Equatable {
    case encoding, length, version, context, key, zeroShared, aead, utf8

    /// The reason as the reference and the vectors spell it.
    public var reason: String {
        switch self {
        case .encoding: return "encoding"
        case .length: return "length"
        case .version: return "version"
        case .context: return "context"
        case .key: return "key"
        case .zeroShared: return "zero_shared"
        case .aead: return "aead"
        case .utf8: return "utf8"
        }
    }
}

/// Unpadded base64url, read strictly: no `=`, no `+` or `/`, no length of 1 mod 4, no stray bits in the last character.
public enum Base64URL {
    private static let alphabet = Array("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_".utf8)
    private static let values: [Int8] = {
        var table = [Int8](repeating: -1, count: 256)
        for (i, c) in alphabet.enumerated() { table[Int(c)] = Int8(i) }
        return table
    }()

    public static func encode(_ data: Data) -> String {
        let bytes = [UInt8](data)
        var out = [UInt8]()
        out.reserveCapacity((bytes.count * 4 + 2) / 3)
        var i = 0
        while i + 3 <= bytes.count {
            let n = UInt32(bytes[i]) << 16 | UInt32(bytes[i + 1]) << 8 | UInt32(bytes[i + 2])
            out += [alphabet[Int(n >> 18 & 63)], alphabet[Int(n >> 12 & 63)], alphabet[Int(n >> 6 & 63)], alphabet[Int(n & 63)]]
            i += 3
        }
        switch bytes.count - i {
        case 1:
            let n = UInt32(bytes[i]) << 16
            out += [alphabet[Int(n >> 18 & 63)], alphabet[Int(n >> 12 & 63)]]
        case 2:
            let n = UInt32(bytes[i]) << 16 | UInt32(bytes[i + 1]) << 8
            out += [alphabet[Int(n >> 18 & 63)], alphabet[Int(n >> 12 & 63)], alphabet[Int(n >> 6 & 63)]]
        default:
            break
        }
        return String(decoding: out, as: UTF8.self)
    }

    /// Throws `PushCryptoError.encoding` on anything but canonical unpadded base64url.
    public static func decode(_ text: String) throws -> Data {
        let chars = Array(text.utf8)
        guard chars.count % 4 != 1 else { throw PushCryptoError.encoding }
        var out = [UInt8]()
        out.reserveCapacity(chars.count * 3 / 4)
        var acc: UInt32 = 0
        var bits = 0
        for c in chars {
            let v = values[Int(c)]
            guard v >= 0 else { throw PushCryptoError.encoding }
            acc = acc << 6 | UInt32(v)
            bits += 6
            if bits >= 8 {
                bits -= 8
                out.append(UInt8(truncatingIfNeeded: acc >> UInt32(bits)))
            }
            acc &= (1 << UInt32(bits)) - 1
        }
        // Leftover bits must be zero, or two texts would decode to the same bytes (the reference re-encodes to check).
        guard acc == 0 else { throw PushCryptoError.encoding }
        return Data(out)
    }
}

public enum PushCrypto {
    public static let version: UInt8 = 0x01
    /// The largest envelope a device opens, decoded.
    public static let maxEnvelope = 3072
    /// The largest envelope a hub seals; opening allows more, so a slightly larger envelope still opens.
    public static let maxSealedEnvelope = 2800
    static let keyLength = 32
    static let nonceLength = 12
    static let tagLength = 16
    static let headerLength = 1 + keyLength + nonceLength
    /// The smallest envelope: the header and a tag around an empty body.
    public static let minEnvelope = headerLength + tagLength

    /// A hub or device id as the key derivation takes it: 1-128 printable ASCII characters, no space or NUL.
    public static func isContextId(_ id: String) -> Bool {
        let bytes = Array(id.utf8)
        return (1...128).contains(bytes.count) && bytes.allSatisfy { (0x21...0x7e).contains($0) }
    }

    /// `"pill.push.v1\0" || hub_id || "\0" || device_id`: the HKDF info and the AEAD's associated data.
    public static func info(hubId: String, deviceId: String) throws -> Data {
        guard isContextId(hubId), isContextId(deviceId) else { throw PushCryptoError.context }
        var out = Data("pill.push.v1\0".utf8)
        out.append(Data(hubId.utf8))
        out.append(0)
        out.append(Data(deviceId.utf8))
        return out
    }

    /// The push key's id: the first 8 bytes of `SHA-256("pill.push.keyid.v1\0" || device_pk)`, as 16 lowercase hex.
    public static func pushKeyId(devicePk: Data) throws -> String {
        guard devicePk.count == keyLength else { throw PushCryptoError.key }
        var input = Data("pill.push.keyid.v1\0".utf8)
        input.append(devicePk)
        return hex(Data(SHA256.hash(data: input)).prefix(8))
    }

    /// The raw X25519 public key of a raw private key.
    public static func publicKey(of privateKey: Data) throws -> Data {
        try importPrivate(privateKey).publicKey.rawRepresentation
    }

    /// A fresh raw X25519 private key (32 bytes).
    public static func generatePrivateKey() -> Data {
        Curve25519.KeyAgreement.PrivateKey().rawRepresentation
    }

    public static func hex(_ data: Data) -> String {
        let digits = Array("0123456789abcdef".utf8)
        var out = [UInt8]()
        out.reserveCapacity(data.count * 2)
        for b in data {
            out.append(digits[Int(b >> 4)])
            out.append(digits[Int(b & 0x0f)])
        }
        return String(decoding: out, as: UTF8.self)
    }

    /// Opens an envelope (`ct`, as it arrives) to its plaintext JSON text; throws `PushCryptoError` on anything but an
    /// intact envelope sealed to this device for this hub.
    public static func open(deviceSk: Data, hubId: String, deviceId: String, ct: String) throws -> String {
        let envelope = [UInt8](try Base64URL.decode(ct))
        guard envelope.count >= minEnvelope, envelope.count <= maxEnvelope else { throw PushCryptoError.length }
        guard envelope[0] == version else { throw PushCryptoError.version }
        let info = try info(hubId: hubId, deviceId: deviceId)
        let ephPk = Data(envelope[1..<(1 + keyLength)])
        let nonce = Data(envelope[(1 + keyLength)..<headerLength])
        let ciphertext = Data(envelope[headerLength..<(envelope.count - tagLength)])
        let tag = Data(envelope[(envelope.count - tagLength)...])
        let device = try importPrivate(deviceSk)
        let devicePk = device.publicKey.rawRepresentation
        let shared = try agree(device, ephPk)
        let key = aeadKey(shared: shared, ephPk: ephPk, devicePk: devicePk, info: info)
        let plain: Data
        do {
            let box = try AES.GCM.SealedBox(nonce: AES.GCM.Nonce(data: nonce), ciphertext: ciphertext, tag: tag)
            plain = try AES.GCM.open(box, using: key, authenticating: info)
        } catch {
            throw PushCryptoError.aead
        }
        return try utf8(plain)
    }

    /// Seals a notification to a device, as the hub does: here for tests. A fixed ephemeral key and nonce are for test
    /// vectors only; left out, fresh random ones are used.
    public static func seal(devicePk: Data, hubId: String, deviceId: String, plaintext: String, ephSk: Data? = nil, nonce: Data? = nil) throws -> String {
        guard devicePk.count == keyLength else { throw PushCryptoError.key }
        let info = try info(hubId: hubId, deviceId: deviceId)
        let nonceBytes = nonce ?? Data(AES.GCM.Nonce())
        guard nonceBytes.count == nonceLength else { throw PushCryptoError.length }
        let eph = try ephSk.map(importPrivate) ?? Curve25519.KeyAgreement.PrivateKey()
        let ephPk = eph.publicKey.rawRepresentation
        let shared = try agree(eph, devicePk)
        let key = aeadKey(shared: shared, ephPk: ephPk, devicePk: devicePk, info: info)
        let sealed: Data
        do {
            let box = try AES.GCM.seal(Data(plaintext.utf8), using: key, nonce: AES.GCM.Nonce(data: nonceBytes), authenticating: info)
            guard let combined = box.combined else { throw PushCryptoError.aead }
            sealed = combined
        } catch {
            throw PushCryptoError.aead
        }
        var envelope = Data([version])
        envelope.append(ephPk)
        envelope.append(sealed)
        guard envelope.count <= maxSealedEnvelope else { throw PushCryptoError.length }
        return Base64URL.encode(envelope)
    }

    // MARK: - Steps (internal so the tests can check each against the vectors' intermediate values)

    static func importPrivate(_ raw: Data) throws -> Curve25519.KeyAgreement.PrivateKey {
        guard raw.count == keyLength else { throw PushCryptoError.key }
        do {
            return try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: raw)
        } catch {
            throw PushCryptoError.key
        }
    }

    /// X25519, refusing a low-order peer key. CryptoKit and BoringSSL may throw on one themselves; that is the same
    /// refusal as an all-zero result, so either way it is `zeroShared`.
    static func agree(_ privateKey: Curve25519.KeyAgreement.PrivateKey, _ peerRaw: Data) throws -> Data {
        guard peerRaw.count == keyLength else { throw PushCryptoError.key }
        // RFC 7748 §5: the agreement ignores bit 255 of the peer's key. Cleared here, not left to the library, so
        // CryptoKit and BoringSSL agree with every other device on a key sent with it set (the salt keeps the wire bytes).
        var masked = Data(peerRaw)
        masked[masked.startIndex + keyLength - 1] &= 0x7f
        let shared: Data
        do {
            let peer = try Curve25519.KeyAgreement.PublicKey(rawRepresentation: masked)
            let secret = try privateKey.sharedSecretFromKeyAgreement(with: peer)
            shared = secret.withUnsafeBytes { Data($0) }
        } catch {
            throw PushCryptoError.zeroShared
        }
        let allZero = shared.withUnsafeBytes { raw in raw.allSatisfy { $0 == 0 } }
        guard !allZero else { throw PushCryptoError.zeroShared }
        return shared
    }

    static func salt(ephPk: Data, devicePk: Data) -> Data {
        Data(SHA256.hash(data: ephPk + devicePk))
    }

    static func aeadKey(shared: Data, ephPk: Data, devicePk: Data, info: Data) -> SymmetricKey {
        HKDF<SHA256>.deriveKey(
            inputKeyMaterial: SymmetricKey(data: shared),
            salt: salt(ephPk: ephPk, devicePk: devicePk),
            info: info,
            outputByteCount: 32
        )
    }

    /// The AEAD key's raw bytes, for the tests (which then need no CryptoKit or swift-crypto import of their own).
    static func aeadKeyBytes(shared: Data, ephPk: Data, devicePk: Data, info: Data) -> Data {
        aeadKey(shared: shared, ephPk: ephPk, devicePk: devicePk, info: info).withUnsafeBytes { Data($0) }
    }

    /// Strict UTF-8, read as `TextDecoder("utf-8", { fatal: true })` reads it: a leading BOM is dropped.
    static func utf8(_ data: Data) throws -> String {
        let text = String(decoding: data, as: UTF8.self)
        // Decoding replaces a bad sequence with U+FFFD, so a lossless round trip means the bytes were valid.
        guard Data(text.utf8) == data else { throw PushCryptoError.utf8 }
        if text.unicodeScalars.first == "\u{FEFF}" {
            return String(String.UnicodeScalarView(text.unicodeScalars.dropFirst()))
        }
        return text
    }
}
