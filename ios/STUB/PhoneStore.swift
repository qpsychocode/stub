import CryptoKit
import Foundation
import Security

enum PhoneStore {
    private static let query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: (Bundle.main.bundleIdentifier ?? "STUB") + ".remote.v1",
        kSecAttrAccount as String: "computer"
    ]

    static func load() throws -> Pairing? {
        var request = query
        request[kSecReturnData as String] = true
        request[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        let status = SecItemCopyMatching(request as CFDictionary, &item)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let bytes = item as? Data,
              let pair = try? JSONDecoder().decode(Pairing.self, from: bytes), pair.secret.count == 32 else {
            throw PhoneFailure.storage
        }
        return pair
    }

    static func save(_ pair: Pairing) throws {
        let values: [String: Any] = [
            kSecValueData as String: try JSONEncoder().encode(pair),
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        ]
        let status = SecItemUpdate(query as CFDictionary, values as CFDictionary)
        if status == errSecItemNotFound {
            let item = query.merging(values) { _, value in value }
            guard SecItemAdd(item as CFDictionary, nil) == errSecSuccess else { throw PhoneFailure.storage }
        } else if status != errSecSuccess { throw PhoneFailure.storage }
    }

    static func forget() throws {
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw PhoneFailure.storage }
    }

    // One encrypted, evictable snapshot for offline reading. Never restore an
    // old board to another pairing, or submit a chat message on reconnect.
    private static var file: URL {
        FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("board.stub")
    }

    private static func key(_ pair: Pairing) -> SymmetricKey {
        HKDF<SHA256>.deriveKey(inputKeyMaterial: pair.key, salt: Data(pair.id.utf8),
                              info: Data("STUB Offline v1".utf8), outputByteCount: 32)
    }

    static func encodeSnapshot(_ board: JSONObject, for pair: Pairing) throws -> Data {
        let snapshot: JSONObject = ["board": board, "time": Date().timeIntervalSince1970 * 1000]
        let bytes = try JSONSerialization.data(withJSONObject: snapshot)
        let box = try AES.GCM.seal(bytes, using: key(pair))
        guard let data = box.combined else { throw PhoneFailure.storage }
        return data
    }

    static func writeSnapshot(_ board: JSONObject, for pair: Pairing) throws {
        let data = try encodeSnapshot(board, for: pair)
        #if os(iOS)
        try data.write(to: file, options: [.atomic, .completeFileProtection])
        #else
        try data.write(to: file, options: .atomic)
        #endif
    }

    static func decodeSnapshot(_ data: Data, for pair: Pairing) throws -> JSONObject? {
        let box = try AES.GCM.SealedBox(combined: data)
        let bytes = try AES.GCM.open(box, using: key(pair))
        return try JSONSerialization.jsonObject(with: bytes) as? JSONObject
    }

    static func readSnapshot(for pair: Pairing) throws -> JSONObject? {
        try decodeSnapshot(Data(contentsOf: file), for: pair)
    }

    static func clearSnapshot() { try? FileManager.default.removeItem(at: file) }
}
