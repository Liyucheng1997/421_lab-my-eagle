// 连接状态。界面只是它的一个视图；连接在后台也继续（见 KeepAlive）。
import Photos
import SwiftUI
import UserNotifications

@MainActor final class Hub: ObservableObject {
    enum Phase { case idle, connecting, online, offline }
    static let shared = Hub()

    @Published private(set) var phase = Phase.idle
    @Published private(set) var info = "在电脑上打开 Magpie，点左侧的「手机互联」，用本机扫描二维码。"
    @Published private(set) var access = PHPhotoLibrary.authorizationStatus(for: .readWrite)
    @Published private(set) var saved = Vault.load()
    @Published var background = UserDefaults.standard.object(forKey: "background") as? Bool ?? true {
        didSet {
            UserDefaults.standard.set(background, forKey: "background")
            keepAlive()
        }
    }
    private var session: Task<Void, Never>?
    private var link: Link?
    private var paused = false // 用户点了断开：在他再连接之前不自动重连
    private var trashing = false

    var authorized: Bool { access == .authorized || access == .limited }
    var title: String {
        switch phase {
        case .idle: return "连接电脑"
        case .connecting: return "正在连接…"
        case .online: return "已连接"
        case .offline: return "连接已断开"
        }
    }

    private func show(_ phase: Phase, _ info: String) {
        self.phase = phase
        self.info = info
        keepAlive()
    }
    private func keepAlive() {
        // 正在用的时候别自动锁屏；重连期间也留着，否则切到后台就再也连不上了
        let linked = phase == .online || (phase == .offline && session != nil)
        UIApplication.shared.isIdleTimerDisabled = linked
        KeepAlive.shared.set(linked && background)
    }

    // ---------- 权限 ----------
    func authorize() async {
        access = await PHPhotoLibrary.requestAuthorization(for: .readWrite)
    }
    func openSettings() {
        if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
    }

    // ---------- 连接 ----------
    func pair(_ code: String) {
        guard let pairing = Pairing.parse(code) else { return show(.idle, "没有识别到 Magpie 配对码，请重新扫码。") }
        #if !targetEnvironment(simulator) // 自动测试点不了这个弹窗
        // 在后台时要靠通知提醒去确认删除；第一次配对时问一次
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { _, _ in }
        #endif
        connect(pairing)
    }
    func resume() { if let saved { connect(saved) } }
    func pause() {
        drop()
        paused = true
        show(.idle, "已断开。点「连接上次的电脑」可以重新连接。")
    }
    func forget() {
        drop()
        Vault.save(nil)
        saved = nil
        show(.idle, "已忘记这台电脑，下次连接请重新扫码。")
    }
    // 回到前台：马上重连，不等下一轮；连着的话让电脑重新读一次相册（刚拍的照片、刚改的权限）
    func wake() {
        access = PHPhotoLibrary.authorizationStatus(for: .readWrite)
        guard let saved, authorized, !paused else { return }
        if session == nil || phase == .offline || (phase == .online && (link?.silence ?? 0) > 35) { connect(saved) }
        else if phase == .online, let link { Task { try? await link.send(["op": "changed"]) } }
    }

    private func drop() {
        session?.cancel()
        session = nil
        link?.close()
        link = nil
    }
    private func connect(_ pairing: Pairing) {
        drop()
        paused = false
        show(.connecting, pairing.name ?? pairing.host)
        session = Task { await self.run(pairing) }
    }
    private func stop(_ phase: Phase, _ text: String) {
        session = nil
        link = nil
        show(phase, text)
    }

    private func run(_ first: Pairing) async {
        var pairing = first, since = Date(), refused = 0
        while !Task.isCancelled {
            let link = Link(pairing)
            self.link = link
            var reason = ""
            do { try await serve(link) } catch { reason = (error as? Failure)?.text ?? "" }
            link.close()
            if Task.isCancelled { return }
            if link.wasWelcomed {
                pairing = saved ?? pairing
                since = Date()
                refused = 0
            } else if link.wasOpened { refused += 1 }
            let fresh = pairing.key == nil
            if fresh && refused > 0 { return stop(.idle, "二维码已失效，请在电脑上刷新后重新扫码。") }
            if refused > 1 { return stop(.idle, "电脑不再认得这台手机（可能已和另一台配对），请重新扫码。") }
            if Date().timeIntervalSince(since) > (fresh ? 45 : 600) {
                return stop(fresh ? .idle : .offline, fresh ? "连不上电脑。" + (reason.isEmpty ? "请检查两者是否在同一个 Wi-Fi，以及电脑的防火墙是否允许 Magpie。" : reason)
                    : "长时间连不上电脑，已停止重连。电脑上打开 Magpie 后点「连接上次的电脑」。")
            }
            if fresh { show(.connecting, reason.isEmpty ? pairing.host : reason) }
            else { show(.offline, "正在自动重连…\n" + (reason.hasPrefix("需要") ? reason : "请确认电脑上的 Magpie 已打开，并和手机在同一个 Wi-Fi。")) }
            try? await Task.sleep(nanoseconds: fresh ? 1_500_000_000 : 5_000_000_000)
        }
    }

    private func serve(_ link: Link) async throws {
        try await link.open()
        var hello: [String: Any] = ["op": "hello", "v": 1, "platform": "ios", "name": UIDevice.current.name, "trash": true, "video": true]
        hello["token"] = link.pairing.token
        hello["key"] = link.pairing.key
        try await link.send(hello)
        let welcome = try await withTimeout(link, 10) { try await link.receive() }
        guard welcome["op"] as? String == "welcome", let key = welcome["key"] as? String else { throw Failure("电脑没有接受连接") }
        link.welcome()
        var pairing = link.pairing
        pairing.token = nil
        pairing.key = key
        pairing.name = (welcome["name"] as? String)?.replacingOccurrences(of: ".local", with: "")
        Vault.save(pairing)
        saved = pairing
        show(.online, (pairing.name ?? "电脑") + "\n正在读取相册…")

        let requests = Requests(link) { [weak self] text in await self?.counted(link, text) } trash: { [weak self] assets in
            guard let self else { return false }
            return try await self.trash(link, assets)
        }
        defer { requests.close() }
        let watch = Task { // 电脑每 15 秒会问一次；一分钟没有动静就是断了
            while !Task.isCancelled {
                try await Task.sleep(nanoseconds: 10_000_000_000)
                if link.silence > 60 { link.close() }
            }
        }
        defer { watch.cancel() }
        while true { try await requests.handle(link.receive()) }
    }
    private func withTimeout<T>(_ link: Link, _ seconds: UInt64, _ body: () async throws -> T) async throws -> T {
        let timer = Task {
            try await Task.sleep(nanoseconds: seconds * 1_000_000_000)
            link.close()
        }
        defer { timer.cancel() }
        return try await body()
    }
    private func counted(_ link: Link, _ text: String) {
        guard link === self.link, phase == .online else { return }
        show(.online, (saved?.name ?? "电脑") + "\n" + text)
    }

    // ---------- 删除 ----------
    // 系统的确认弹窗只能在前台出现。在后台时发通知，等用户点开
    private func trash(_ link: Link, _ assets: [PHAsset]) async throws -> Bool {
        guard !trashing else { throw Failure("手机上还有一个删除请求没有处理") }
        trashing = true
        defer { trashing = false }
        let center = UNUserNotificationCenter.current(), id = "trash"
        if UIApplication.shared.applicationState == .background {
            let content = UNMutableNotificationContent()
            content.title = "电脑请求删除 \(assets.count) 项照片或视频"
            content.body = "点此打开 Magpie 确认，3 分钟内有效"
            content.sound = .default
            try? await center.add(UNNotificationRequest(identifier: id, content: content, trigger: nil))
            defer { center.removeDeliveredNotifications(withIdentifiers: [id]) }
            let deadline = Date().addingTimeInterval(170) // 电脑等 180 秒
            while UIApplication.shared.applicationState == .background {
                guard link.isOpen, Date() < deadline else { throw Failure("手机端没有及时确认，已取消删除") }
                try await Task.sleep(nanoseconds: 300_000_000)
            }
        }
        guard link.isOpen else { throw Failure("连接已断开，已取消删除") }
        return try await Gallery.delete(assets)
    }
}

// 处理电脑发来的请求。缩略图同时进行；原件和视频逐个来，免得占满存储和网络
private final class Requests: @unchecked Sendable {
    private let link: Link
    private let gallery: Gallery
    private let counted: @Sendable (String) async -> Void
    private let trash: @Sendable ([PHAsset]) async throws -> Bool
    private var last: Task<Void, Never>? // 只在 handle 里读写，handle 不会同时进来两次

    init(_ link: Link, counted: @escaping @Sendable (String) async -> Void, trash: @escaping @Sendable ([PHAsset]) async throws -> Bool) {
        self.link = link
        self.counted = counted
        self.trash = trash
        let changes = Debounce(0.65) { Task { try? await link.send(["op": "changed"]) } }
        gallery = Gallery { changes.poke() }
    }
    func close() {
        gallery.close()
        link.close()
    }

    func handle(_ message: [String: Any]) async throws {
        let op = message["op"] as? String ?? "", req = message["req"] as? Int ?? 0
        switch op {
        case "ping": try await link.send(["op": "pong"])
        case "original", "chunk":
            let before = last
            last = Task.detached { [self] in
                await before?.value
                await answer(op, req, message)
            }
        default: Task.detached { [self] in await answer(op, req, message) }
        }
    }

    private func answer(_ op: String, _ req: Int, _ m: [String: Any]) async {
        guard link.isOpen else { return }
        let id = m["id"] as? String ?? "", link = link
        do {
            switch op {
            case "list":
                let status = PHPhotoLibrary.authorizationStatus(for: .readWrite)
                guard status == .authorized || status == .limited else { throw Failure("请在 iPhone / iPad 上允许 Magpie 访问照片") }
                let count = try await gallery.list(link, limited: status == .limited)
                await counted("已共享 \(count.photos) 张照片" + (count.videos > 0 ? "、\(count.videos) 段视频" : "") + (status == .limited ? " · 部分授权" : ""))
            case "thumb", "preview":
                let data = try await gallery.jpeg(id, edge: op == "thumb" ? 384 : 2048) { link.progress(req) }
                try await link.send(["req": req], data)
            case "original": try await gallery.original(link, req: req, id: id, live: m["part"] as? String == "live")
            case "chunk": try await gallery.chunk(link, req: req, id: id, at: (m["at"] as? NSNumber)?.int64Value ?? -1, length: m["length"] as? Int ?? 0)
            case "trash":
                let assets = try await gallery.forTrash(m["items"] as? [[String: Any]] ?? []) { link.progress(req) }
                link.progress(req, force: true) // 从现在起电脑再等 180 秒
                let ok = try await confirm(req, assets)
                try await link.send(["op": "reply", "req": req, "trashed": ok])
            default: throw Failure("不支持此操作")
            }
        } catch {
            let text = (error as? LocalizedError)?.errorDescription ?? "手机端出错：\(error.localizedDescription)"
            try? await link.send(["op": req == 0 ? "error" : "reply", "req": req, "error": text])
        }
    }
    // 确认弹窗开着的时候让电脑继续等：弹窗收不回来，电脑先放弃的话，之后点了删除它也不知道
    private func confirm(_ req: Int, _ assets: [PHAsset]) async throws -> Bool {
        let link = link
        let waiting = Task {
            while true {
                try await Task.sleep(nanoseconds: 20_000_000_000)
                if await UIApplication.shared.applicationState != .background { link.progress(req, force: true) }
            }
        }
        defer { waiting.cancel() }
        return try await trash(assets)
    }
}

// 相册一次变动会来好几个通知，攒一下再告诉电脑
private final class Debounce: @unchecked Sendable {
    private let queue = DispatchQueue(label: "magpie.debounce"), delay: Double, action: @Sendable () -> Void
    private var pending: DispatchWorkItem?
    init(_ delay: Double, _ action: @escaping @Sendable () -> Void) { self.delay = delay; self.action = action }
    func poke() {
        queue.async { [self] in
            pending?.cancel()
            let next = DispatchWorkItem(block: action)
            pending = next
            queue.asyncAfter(deadline: .now() + delay, execute: next)
        }
    }
}
