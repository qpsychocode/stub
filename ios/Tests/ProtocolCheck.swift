import CryptoKit
import Foundation

// Fixed, public test vectors produced by an independent X25519/HKDF/AES-GCM
// client. The optional second check uses a one-off loopback server and does
// not read or modify the Keychain, hardware permissions or the offline file.
@main
struct ProtocolCheck {
    static func main() async throws {
        let id = "12345678-1234-4234-8234-123456789abc"
        let qr = "stub1|192.168.10.5|49372|\(id)|NYBy1jZYgNGu6jKa35EhODhR7SGijjt16WXQ0s0WYlQ="
        let phone = try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: Data((0..<32).map { UInt8($0) }))
        let proposal = try Pairing.prepare(qr, phone: phone)
        precondition(proposal.code == "630937")
        precondition(proposal.publicKey == "j0DFrbaPJWJK5bIU6nZ6bslNgp09e14a0bpvPiE4KF8=")
        let pair = proposal.pair
        precondition(pair.address == "192.168.10.5:49372")
        precondition(pair.secret.base64EncodedString() == "8Et3x+EgTD2c3tPX1eYXdgNjcWl99qszvGsCRRy/Me8=")
        for host in ["0.0.0.0", "172.32.0.1", "100.128.0.1", "8.8.8.8", "192.168.01.4", "localhost", "10.0.0.1/path"] {
            let input = qr.replacingOccurrences(of: "192.168.10.5", with: host)
            precondition((try? Pairing.prepare(input)) == nil)
        }
        for host in ["10.1.1.1", "172.31.0.1", "192.168.0.1", "127.0.0.1", "100.64.0.1", "169.254.10.2"] {
            precondition(Pairing.local(host))
        }
        for invalid in [qr + "|extra", String(qr.dropLast(4)), qr.replacingOccurrences(of: id, with: "x"),
                        qr.replacingOccurrences(of: "|49372|", with: "|65536|"),
                        qr.replacingOccurrences(of: "|49372|", with: "|0|")] {
            precondition((try? Pairing.prepare(invalid)) == nil)
        }
        let challenge = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYX"
        let oversized = ["message": String(repeating: "я", count: 40_000)]
        precondition((try? pair.seal(oversized, challenge: challenge)) == nil)
        let context = id + "/" + challenge
        let sent = try pair.seal(["kind": "sync"], challenge: challenge)
        guard let base64 = sent.payload["box"] as? String, let data = Data(base64Encoded: base64) else {
            fatalError("Missing sealed request")
        }
        let request = try AES.GCM.open(AES.GCM.SealedBox(combined: data), using: pair.key,
                                       authenticating: Data(("STUB1/request/" + context).utf8))
        let json = try JSONSerialization.jsonObject(with: request) as? JSONObject
        precondition(json?["kind"] as? String == "sync")
        let prefix = "STUB1/response/" + context + "/"
        precondition(sent.responseAAD == Data((prefix + data.prefix(12).base64EncodedString()).utf8))

        let aad = Data((prefix + "AAECAwQFBgcICQoL").utf8)
        let packet = ["box": "EBESExQVFhcYGRobvhjUqP1HYs+kpfjUZ2I8cDpClgE98oTcV5Oh"]
        let result = try pair.open(packet, authenticating: aad)
        precondition(result["ok"] as? Bool == true)
        precondition((try? pair.open(packet, authenticating: Data("invalid".utf8))) == nil)
        precondition((try? pair.open(sent.payload, authenticating: sent.responseAAD)) == nil)
        var snapshot = try PhoneStore.encodeSnapshot(["project": "Задачи"], for: pair)
        let restored = try PhoneStore.decodeSnapshot(snapshot, for: pair)
        let board = restored?["board"] as? JSONObject
        precondition(board?["project"] as? String == "Задачи")
        let other = Pairing(host: pair.host, port: pair.port, id: UUID().uuidString, secret: pair.secret)
        precondition((try? PhoneStore.decodeSnapshot(snapshot, for: other)) == nil)
        snapshot[0] ^= 1
        precondition((try? PhoneStore.decodeSnapshot(snapshot, for: pair)) == nil)
        print("PASS Swift pairing, local addresses, encrypted exchange, response binding and offline cache")
        if CommandLine.arguments.count == 2 {
            try await integration(CommandLine.arguments[1])
        }
    }

    static func integration(_ qr: String) async throws {
        let proposal = try Pairing.prepare(qr)
        let pair = proposal.pair
        precondition(pair.host == "127.0.0.1")
        let connection = Connection()
        let hello = ["kind": "hello"]
        let pending = try await connection.exchange(pair, hello, publicKey: proposal.publicKey)
        precondition(pending["pending"] as? Bool == true)
        FileHandle.standardOutput.write(Data("COMPARE \(proposal.code)\n".utf8))
        precondition(readLine() == "approved")
        let connected = try await connection.exchange(pair, hello, publicKey: proposal.publicKey)
        precondition(connected["ok"] as? Bool == true)
        let result = try await connection.exchange(pair, ["kind": "sync", "project": "test"])
        let board = result["board"] as? JSONObject
        precondition(board?["computer"] as? String == "Тест STUB")
        guard let revision = board?["revision"] as? String else { fatalError("Missing revision") }
        let next = try await connection.exchange(pair, ["kind": "sync", "project": "test", "revision": revision])
        precondition(next["unchanged"] as? Bool == true)
        print("PASS Swift URLSession and the desktop RemoteHost")
    }
}
