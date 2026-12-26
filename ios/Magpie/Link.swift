// Magpie Link v1（docs/手机互联.md）：手机主动连电脑，只认二维码里那张证书的指纹。
// 一条消息 = 4 字节大端 JSON 长度 + UTF-8 JSON；JSON 里有 bytes 时后面紧跟那么多字节的内容。
import CryptoKit
import Foundation
import Network

struct Failure: LocalizedError {
    let text: String
    init(_ text: String) { self.text = text }
    var errorDescription: String? { text }
}

func hex<D: Sequence>(_ digest: D) -> String where D.Element == UInt8 { digest.map { String(format: "%02x", $0) }.joined() }

// 回调可能来不止一次（或在超时之后才来），只认第一次
final class Once<T>: @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: CheckedContinuation<T, Error>?
    init(_ continuation: CheckedContinuation<T, Error>) { self.continuation = continuation }
    func finish(_ result: Result<T, Error>) {
        lock.lock()
        let waiting = continuation
        continuation = nil
        lock.unlock()
        waiting?.resume(with: result)
    }
}

// 二维码的内容；配对成功后 token 换成 key，存进钥匙串
struct Pairing: Codable {
    var magpie: Int
    var host: String
    var port: Int
    var pin: String
    var token: String?
    var key: String?
    var name: String?

    static func parse(_ text: String) -> Pairing? {
        guard let p = try? JSONDecoder().decode(Pairing.self, from: Data(text.utf8)), p.magpie == 1,
              IPv4Address(p.host) != nil, (1...65535).contains(p.port),
              p.pin.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              p.token != nil || p.key != nil else { return nil }
        return p
    }
}

final class Link: @unchecked Sendable {
    let pairing: Pairing
    private let connection: NWConnection
    private let queue = DispatchQueue(label: "magpie.link")
    private let lock = NSLock() // 保护下面这些，也保证一条消息的头和内容挨着发
    private var seen = Date()
    private var reported = Date.distantPast
    private var opened = false, welcomed = false, closed = false

    init(_ pairing: Pairing) {
        self.pairing = pairing
        let tls = NWProtocolTLS.Options()
        sec_protocol_options_set_min_tls_protocol_version(tls.securityProtocolOptions, .TLSv12)
        let pin = pairing.pin
        sec_protocol_options_set_verify_block(tls.securityProtocolOptions, { _, trust, done in
            let chain = SecTrustCopyCertificateChain(sec_trust_copy_ref(trust).takeRetainedValue()) as? [SecCertificate]
            guard let leaf = chain?.first else { return done(false) }
            done(hex(SHA256.hash(data: SecCertificateCopyData(leaf) as Data)) == pin)
        }, queue)
        let tcp = NWProtocolTCP.Options()
        tcp.noDelay = true
        tcp.connectionTimeout = 6
        let parameters = NWParameters(tls: tls, tcp: tcp)
        parameters.prohibitedInterfaceTypes = [.cellular] // 只走局域网
        connection = NWConnection(host: NWEndpoint.Host(pairing.host), port: NWEndpoint.Port(rawValue: UInt16(pairing.port))!, using: parameters)
    }

    private func locked<T>(_ body: () throws -> T) rethrows -> T {
        lock.lock()
        defer { lock.unlock() }
        return try body()
    }
    var isOpen: Bool { locked { welcomed && !closed } }
    var wasOpened: Bool { locked { opened } }     // 加密连接建立过：之后马上断开就是电脑不认
    var wasWelcomed: Bool { locked { welcomed } }
    var silence: TimeInterval { locked { Date().timeIntervalSince(seen) } }
    func welcome() { locked { welcomed = true } }

    func open() async throws {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            let once = Once(continuation)
            connection.stateUpdateHandler = { [weak self] state in
                switch state {
                case .ready:
                    self?.locked { self?.opened = true }
                    once.finish(.success(()))
                case .waiting:
                    if self?.connection.currentPath?.unsatisfiedReason == .localNetworkDenied {
                        once.finish(.failure(Failure("需要「本地网络」权限。请在系统弹窗里点「允许」，或到 设置 → 隐私与安全性 → 本地网络 打开 Magpie。")))
                    }
                case .failed(let error): once.finish(.failure(error))
                case .cancelled: once.finish(.failure(Failure("连接已断开")))
                default: break
                }
            }
            queue.asyncAfter(deadline: .now() + 9) { once.finish(.failure(Failure("连接超时"))) }
            connection.start(queue: queue)
        }
    }
    func close() {
        locked { closed = true }
        connection.cancel()
    }

    // ---------- 收发 ----------
    private func enqueue(_ message: [String: Any], _ data: Data?, _ done: @escaping @Sendable (NWError?) -> Void) throws {
        var message = message
        if let data { message["bytes"] = data.count }
        let json = try JSONSerialization.data(withJSONObject: message)
        var frame = Data(capacity: 4 + json.count)
        withUnsafeBytes(of: UInt32(json.count).bigEndian) { frame.append(contentsOf: $0) }
        frame.append(json)
        locked {
            guard let data, !data.isEmpty else {
                connection.send(content: frame, completion: .contentProcessed(done))
                return
            }
            connection.send(content: frame, completion: .contentProcessed { _ in }) // 出错时下面那次也会报
            connection.send(content: data, completion: .contentProcessed(done))
        }
    }
    func send(_ message: [String: Any], _ data: Data? = nil) async throws {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            let once = Once(continuation)
            do {
                try enqueue(message, data) { error in once.finish(error.map { .failure($0) } ?? .success(())) }
            } catch { once.finish(.failure(error)) }
        }
    }
    // 从 iCloud 下载、核对原件都可能很久；隔一会儿报告一次，电脑就不会当成超时
    func progress(_ req: Int, force: Bool = false) {
        let due: Bool = locked {
            guard force || Date().timeIntervalSince(reported) > 1 else { return false }
            reported = Date()
            return true
        }
        if due { try? enqueue(["op": "progress", "req": req, "done": 0], nil) { _ in } }
    }

    private func read(_ count: Int) async throws -> Data {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Data, Error>) in
            connection.receive(minimumIncompleteLength: count, maximumLength: count) { data, _, _, error in
                if let data, data.count == count { continuation.resume(returning: data) }
                else { continuation.resume(throwing: error ?? Failure("连接已断开")) }
            }
        }
    }
    func receive() async throws -> [String: Any] {
        let size = try await read(4).reduce(0) { $0 << 8 | Int($1) }
        guard size > 0, size <= 1 << 20 else { throw Failure("消息格式错误") }
        let body = try await read(size)
        locked { seen = Date() }
        guard let message = try JSONSerialization.jsonObject(with: body) as? [String: Any] else { throw Failure("消息格式错误") }
        return message
    }
}

// 配对信息只放在这台设备的钥匙串里，不进备份，也不同步到 iCloud
enum Vault {
    private static let query: [CFString: Any] = [kSecClass: kSecClassGenericPassword, kSecAttrService: "magpie", kSecAttrAccount: "computer"]
    static func load() -> Pairing? {
        var found: CFTypeRef?
        let ask = query.merging([kSecReturnData: true]) { $1 }
        guard SecItemCopyMatching(ask as CFDictionary, &found) == errSecSuccess, let data = found as? Data else { return nil }
        return try? JSONDecoder().decode(Pairing.self, from: data)
    }
    static func save(_ pairing: Pairing?) {
        SecItemDelete(query as CFDictionary)
        guard let pairing, let data = try? JSONEncoder().encode(pairing) else { return }
        // 锁屏后也要能读：后台重连时用
        let add = query.merging([kSecValueData: data, kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]) { $1 }
        let status = SecItemAdd(add as CFDictionary, nil)
        if status != errSecSuccess { NSLog("magpie: keychain %d", status) }
    }
}
