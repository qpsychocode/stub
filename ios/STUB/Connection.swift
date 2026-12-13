import CryptoKit
import Foundation

typealias JSONObject = [String: Any]

enum PhoneFailure: String, Error {
    case invalid, unauthorized, offline, storage, camera, cancelled, large
}

struct Pairing: Codable {
    let host: String
    let port: Int
    let id: String
    let secret: Data

    var key: SymmetricKey { SymmetricKey(data: secret) }
    var address: String { "\(host):\(port)" }

    static func local(_ input: String) -> Bool {
        let parts = input.components(separatedBy: ".")
        let bytes = parts.compactMap { UInt8($0) }
        guard bytes.count == 4, bytes.map({ String($0) }) == parts else { return false }
        let a = bytes[0], b = bytes[1]
        return a == 10 || a == 127 || (a == 172 && (16...31).contains(b)) ||
            (a == 192 && b == 168) || (a == 100 && (64...127).contains(b)) || (a == 169 && b == 254)
    }

    // Only the ephemeral public key is in the QR code. Both screens derive the
    // comparison digits locally. No credential is sent through the web view.
    static func prepare(_ text: String, phone: Curve25519.KeyAgreement.PrivateKey = .init()) throws -> Proposal {
        let parts = text.trimmingCharacters(in: .whitespacesAndNewlines).components(separatedBy: "|")
        guard parts.count == 5, parts[0] == "stub1", local(parts[1]),
              let port = Int(parts[2]), (1...65535).contains(port), String(port) == parts[2],
              let uuid = UUID(uuidString: parts[3]), uuid.uuidString.lowercased() == parts[3],
              let raw = Data(base64Encoded: parts[4]), raw.count == 32 else { throw PhoneFailure.invalid }
        let desktop = try Curve25519.KeyAgreement.PublicKey(rawRepresentation: raw)
        let shared = try phone.sharedSecretFromKeyAgreement(with: desktop)
        let derived = shared.hkdfDerivedSymmetricKey(using: SHA256.self, salt: Data(parts[3].utf8),
                                                     sharedInfo: Data("STUB Remote v1".utf8), outputByteCount: 32)
        let secret = derived.withUnsafeBytes { Data($0) }
        let digest = SHA256.hash(data: secret)
        let number = digest.prefix(3).reduce(0) { ($0 << 8) | Int($1) } % 1_000_000
        let pair = Pairing(host: parts[1], port: port, id: parts[3], secret: secret)
        return Proposal(pair: pair, code: String(format: "%06d", number),
                        publicKey: phone.publicKey.rawRepresentation.base64EncodedString())
    }

    func seal(_ request: JSONObject, challenge: String) throws -> (payload: JSONObject, responseAAD: Data) {
        let plain = try JSONSerialization.data(withJSONObject: request)
        guard plain.count <= 70 * 1024 else { throw PhoneFailure.large }
        let context = id + "/" + challenge
        let box = try AES.GCM.seal(plain, using: key, authenticating: Data(("STUB1/request/" + context).utf8))
        guard let combined = box.combined else { throw PhoneFailure.invalid }
        let response = "STUB1/response/" + context + "/" + combined.prefix(12).base64EncodedString()
        return (["id": id, "challenge": challenge, "box": combined.base64EncodedString()], Data(response.utf8))
    }

    func open(_ envelope: JSONObject, authenticating aad: Data) throws -> JSONObject {
        guard let encoded = envelope["box"] as? String, let data = Data(base64Encoded: encoded) else {
            throw PhoneFailure.unauthorized
        }
        let plain = try AES.GCM.open(AES.GCM.SealedBox(combined: data), using: key, authenticating: aad)
        guard let value = try JSONSerialization.jsonObject(with: plain) as? JSONObject else {
            throw PhoneFailure.invalid
        }
        return value
    }
}

struct Proposal {
    let pair: Pairing
    let code: String
    let publicKey: String
}

private final class LocalOnly: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

// Run URLSession byte reads, cryptography and Keychain work off the UI thread.
actor Connection {
    private let session: URLSession
    private var current: Pairing?
    private var proposal: Proposal?
    private var generation = UUID()
    private var latestRequest = UUID()

    init() {
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.httpShouldSetCookies = false
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.timeoutIntervalForRequest = 8
        config.timeoutIntervalForResource = 15
        session = URLSession(configuration: config, delegate: LocalOnly(), delegateQueue: nil)
    }

    private func fetch(_ pair: Pairing, _ path: String, payload: JSONObject? = nil) async throws -> JSONObject {
        guard Pairing.local(pair.host), (1...65535).contains(pair.port),
              let url = URL(string: "http://" + pair.address + "/v1/" + path) else { throw PhoneFailure.invalid }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData)
        if let payload {
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: payload)
        }
        let (bytes, response) = try await session.bytes(for: request)
        guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
            bytes.task.cancel()
            throw PhoneFailure.unauthorized
        }
        let limit = payload == nil ? 1024 : 12 * 1024 * 1024
        guard response.expectedContentLength <= Int64(limit) else {
            bytes.task.cancel()
            throw PhoneFailure.large
        }
        var data = Data()
        for try await byte in bytes {
            if data.count >= limit { bytes.task.cancel(); throw PhoneFailure.large }
            data.append(byte)
        }
        guard let json = try JSONSerialization.jsonObject(with: data) as? JSONObject else { throw PhoneFailure.invalid }
        return json
    }

    func exchange(_ pair: Pairing, _ request: JSONObject, publicKey: String? = nil) async throws -> JSONObject {
        let start = generation
        let first = try await fetch(pair, "challenge")
        guard start == generation else { throw PhoneFailure.cancelled }
        guard let challenge = first["challenge"] as? String, Data(base64Encoded: challenge)?.count == 24 else {
            throw PhoneFailure.invalid
        }
        let sealed = try pair.seal(request, challenge: challenge)
        var payload = sealed.payload
        if let publicKey { payload["publicKey"] = publicKey }
        let envelope = try await fetch(pair, "request", payload: payload)
        guard start == generation else { throw PhoneFailure.cancelled }
        do { return try pair.open(envelope, authenticating: sealed.responseAAD) }
        catch { throw PhoneFailure.unauthorized }
    }

    func call(_ event: JSONObject) async throws -> JSONObject {
        switch event["action"] as? String {
        case "bootstrap":
            generation = UUID()
            proposal = nil
            current = try PhoneStore.load()
            guard let pair = current else { return ["paired": false] }
            var result: JSONObject = ["paired": true, "address": pair.address]
            if let cache = try? PhoneStore.readSnapshot(for: pair) { result["cache"] = cache }
            return result
        case "prepare":
            guard let text = event["text"] as? String, text.count < 256 else { throw PhoneFailure.invalid }
            generation = UUID()
            proposal = nil
            proposal = try Pairing.prepare(text)
            guard let proposal else { throw PhoneFailure.invalid }
            return ["code": proposal.code, "address": proposal.pair.address]
        case "confirm":
            guard let proposal else { throw PhoneFailure.cancelled }
            let pair = proposal.pair
            let result = try await exchange(pair, ["kind": "hello"], publicKey: proposal.publicKey)
            if result["ok"] as? Bool == true {
                try PhoneStore.save(pair)
                generation = UUID()
                PhoneStore.clearSnapshot()
                current = pair
                self.proposal = nil
                return ["paired": true, "address": pair.address]
            }
            return ["paired": false]
        case "cancel":
            generation = UUID()
            proposal = nil
            return [:]
        case "forget":
            generation = UUID()
            try PhoneStore.forget()
            current = nil
            proposal = nil
            PhoneStore.clearSnapshot()
            return [:]
        case "request":
            guard proposal == nil, let pair = current, let request = event["request"] as? JSONObject,
                  let kind = request["kind"] as? String, ["sync","send","ticket","stop","queue"].contains(kind)
            else { throw PhoneFailure.invalid }
            let token = UUID(), start = generation
            latestRequest = token
            do {
                let result = try await exchange(pair, request)
                if token == latestRequest, let board = result["board"] as? JSONObject {
                    try? PhoneStore.writeSnapshot(board, for: pair)
                }
                return result
            } catch PhoneFailure.unauthorized {
                // A late response from a previous pairing must not wipe a new board.
                if start == generation && token == latestRequest { PhoneStore.clearSnapshot() }
                throw PhoneFailure.unauthorized
            }
        default:
            throw PhoneFailure.invalid
        }
    }
}
