// MagpieUsb（Mac 版）：通过数据线读取 iPhone / iPad 的照片和视频，用系统的 ImageCaptureCore（“图像捕捉”用的也是它）。
// 和 Windows 版 MagpieUsb.cs 一样，在标准输入输出上说 Magpie Link v1（docs/手机互联.md）：
// 4 字节大端 JSON 长度 + UTF-8 JSON，JSON 里有 bytes 时后面跟着那么多字节的内容。
// 一个进程只服务一台设备：等到苹果设备接上就开始，拔掉就退出，由 src/main/usb.js 重新启动。
// 编译：scripts/build-usb.sh。测试：MAGPIE_USB_FOLDER=<文件夹> 把一个文件夹当成设备。
import CryptoKit
import Foundation
import ImageCaptureCore
import ImageIO

struct Failure: Error { let text: String; init(_ text: String) { self.text = text } }
let lockedText = "读不到照片：请解锁 iPhone / iPad，并在弹窗中点「信任」。点好后会自动读取。"
let tracing = ProcessInfo.processInfo.environment["MAGPIE_USB_TRACE"] != nil
func trace(_ text: String) { if tracing { FileHandle.standardError.write(Data(("usb: " + text + "\n").utf8)) } }

// ---------- 收发消息 ----------
let outLock = NSLock()
func send(_ message: [String: Any], _ data: Data? = nil) {
    var message = message
    if let data = data { message["bytes"] = data.count }
    guard let json = try? JSONSerialization.data(withJSONObject: message) else { return }
    var size = UInt32(json.count).bigEndian
    var frame = Data(bytes: &size, count: 4)
    frame.append(json)
    if let data = data { frame.append(data) }
    outLock.lock()
    defer { outLock.unlock() }
    frame.withUnsafeBytes { raw in
        var at = 0
        while at < raw.count {
            let n = write(1, raw.baseAddress! + at, raw.count - at)
            if n < 0 && errno == EINTR { continue }
            if n <= 0 { exit(0) } // Magpie 已经关了
            at += n
        }
    }
}

func readExactly(_ count: Int) -> Data? {
    var data = Data(count: count)
    let ok = data.withUnsafeMutableBytes { raw -> Bool in
        var at = 0
        while at < count {
            let n = read(0, raw.baseAddress! + at, count - at)
            if n < 0 && errno == EINTR { continue }
            if n <= 0 { return false }
            at += n
        }
        return true
    }
    return ok ? data : nil
}

func sha256(_ data: Data) -> String { SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() }

// 读大文件时每隔一会儿报告一次，免得 Magpie 当成超时
var lastProgress = Date.distantPast // 只在 work 上读写
func progress(_ req: Int, _ done: Int64) {
    guard Date().timeIntervalSince(lastProgress) > 0.25 else { return }
    lastProgress = Date()
    send(["op": "progress", "req": req, "done": done])
}
let cancelLock = NSLock()
var cancelled: Set<Int> = [] // 查看器不等了的请求
func isCancelled(_ req: Int) -> Bool { cancelLock.lock(); defer { cancelLock.unlock() }; return cancelled.contains(req) }

// 缩略图一律转成 JPEG，长边不超过 side
func jpeg(_ data: Data, side: Int) -> Data? {
    guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
    let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: side]
    guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
    let out = NSMutableData()
    guard let target = CGImageDestinationCreateWithData(out, "public.jpeg" as CFString, 1, nil) else { return nil }
    CGImageDestinationAddImage(target, image, [kCGImageDestinationLossyCompressionQuality: 0.85] as CFDictionary)
    return CGImageDestinationFinalize(target) ? out as Data : nil
}

// ---------- 设备上的文件 ----------
protocol DeviceFile {
    var handle: String { get }
    var name: String { get }
    var size: Int64 { get }
    var folder: String? { get }
    var date: Date? { get }
    func read(_ each: (Data) throws -> Void) throws // 一块一块地读
    func thumbnail() throws -> Data
}
extension DeviceFile {
    func data() throws -> Data {
        var all = Data(capacity: Int(size))
        try read { all.append($0) }
        return all
    }
    // 边读边写到 path（nil 就只算摘要），几个 GB 的视频也不占内存。返回 SHA-256
    func copy(to path: String?, req: Int) throws -> String {
        var target: FileHandle?
        if let path = path {
            guard FileManager.default.createFile(atPath: path, contents: nil), let file = FileHandle(forWritingAtPath: path) else {
                throw Failure("无法写入文件，请检查素材库所在磁盘")
            }
            target = file
        }
        defer { try? target?.close() }
        var hash = SHA256(), done: Int64 = 0
        try read { part in
            if isCancelled(req) { throw Failure("已取消") }
            try target?.write(contentsOf: part)
            hash.update(data: part)
            done += Int64(part.count)
            progress(req, done)
        }
        guard done == size else { throw Failure("读取的文件大小不一致，请重试") }
        return hash.finalize().map { String(format: "%02x", $0) }.joined()
    }
}

struct Photo { let file: DeviceFile; let live: DeviceFile? }

let work = DispatchQueue(label: "magpie.usb") // 逐个处理请求；主线程留给 ImageCaptureCore 的回调
var photos: [String: Photo] = [:]             // 只在 work 上读写
let images: Set<String> = ["jpg", "jpeg", "png", "gif", "webp", "heic", "heif", "avif", "bmp", "dng", "tif", "tiff"]
let movies: Set<String> = ["mov", "mp4", "m4v"]
let liveMax: Int64 = 128 << 20 // 协议里单个文件最大 128 MiB；更大的 MOV 不是实况，当作单独的视频

func album(_ file: DeviceFile) -> String {
    // iOS 的文件夹名像 202602__（年 + 月），显示成 2026 年 2 月
    if let folder = file.folder, folder.count >= 6, let year = Int(folder.prefix(4)),
       let month = Int(folder.dropFirst(4).prefix(2)), year >= 1980, (1...12).contains(month) {
        return "\(year) 年 \(month) 月"
    }
    if let date = file.date {
        let c = Calendar(identifier: .gregorian).dateComponents([.year, .month], from: date)
        return "\(c.year!) 年 \(c.month!) 月"
    }
    return file.folder.flatMap { $0.isEmpty ? nil : $0 } ?? "其他"
}

func sendList(_ files: [DeviceFile]) {
    func stem(_ f: DeviceFile) -> String { (f.folder ?? "") + "/" + (f.name as NSString).deletingPathExtension.lowercased() }
    func ext(_ f: DeviceFile) -> String { (f.name as NSString).pathExtension.lowercased() }
    var videos: [String: DeviceFile] = [:]
    for f in files where ext(f) == "mov" && f.size > 0 && f.size <= liveMax { videos[stem(f)] = f }
    var found: [Photo] = files.filter { images.contains(ext($0)) && $0.size > 0 }.map { Photo(file: $0, live: videos[stem($0)]) }
    let paired = Set(found.compactMap { $0.live?.handle })
    found += files.filter { movies.contains(ext($0)) && $0.size > 0 && !paired.contains($0.handle) }.map { Photo(file: $0, live: nil) }
    found.sort { a, b in
        let x = a.file.date ?? .distantPast, y = b.file.date ?? .distantPast
        return x != y ? x > y : a.file.name > b.file.name
    }
    var listing: [String: Photo] = [:]
    var page: [[String: Any]] = []
    send(["op": "begin", "limited": false])
    for p in found {
        let id = "\(p.file.handle)/\(p.file.size)"
        listing[id] = p
        var item: [String: Any] = ["id": id, "name": p.file.name, "size": p.file.size, "album": album(p.file)]
        if let live = p.live { item["live"] = live.size }
        if let date = p.file.date, date.timeIntervalSince1970 > 315_532_800 { item["time"] = Int64(date.timeIntervalSince1970 * 1000) }
        page.append(item)
        if page.count == 300 { send(["op": "page", "items": page]); page = [] }
    }
    if !page.isEmpty { send(["op": "page", "items": page]) }
    photos = listing
    send(["op": "end"])
    trace("listed \(found.count) of \(files.count) files")
}

protocol Source: AnyObject {
    func list() throws
    func delete(_ files: [DeviceFile], req: Int) throws // 有一个没删掉就抛错
}
var source: Source!

func handle(_ m: [String: Any]) {
    let op = m["op"] as? String ?? ""
    let req = m["req"] as? Int ?? 0
    func photo() throws -> Photo {
        guard let id = m["id"] as? String, let p = photos[id] else { throw Failure("照片已变动，请刷新") }
        return p
    }
    do {
        switch op {
        case "welcome": break
        case "list": try source.list()
        case "thumb", "preview":
            send(["req": req], try photo().file.thumbnail())
        case "original":
            let p = try photo()
            guard let file = m["part"] as? String == "live" ? p.live : p.file else { throw Failure("这张照片没有实况视频") }
            let data = try file.data()
            guard Int64(data.count) == file.size else { throw Failure("读取的文件大小不一致，请重试") }
            send(["req": req, "sha256": sha256(data)], data)
        case "save": // 原件由这里直接写进文件：两边都在这台电脑上
            let p = try photo()
            guard let path = m["path"] as? String else { throw Failure("不支持此操作") }
            send(["req": req, "sha256": try p.file.copy(to: path, req: req)])
        case "trash":
            guard let items = m["items"] as? [[String: Any]], (1...1000).contains(items.count) else { throw Failure("无效的照片数量") }
            // 全部核对过才开始删：编号里带着大小；移动时还要和电脑上那份的摘要一致
            var files: [DeviceFile] = []
            for item in items {
                guard let id = item["id"] as? String, let p = photos[id] else { throw Failure("照片已变动，请刷新") }
                progress(req, 0)
                if let sha = item["sha256"] as? String, try p.file.copy(to: nil, req: req) != sha { throw Failure("原图已变化，已取消删除") }
                files.append(p.file)
                if let live = p.live, !files.contains(where: { $0.handle == live.handle }) { files.append(live) }
            }
            try source.delete(files, req: req)
            send(["op": "reply", "req": req, "trashed": true])
        default: throw Failure("不支持此操作")
        }
    } catch {
        let text = (error as? Failure)?.text ?? "读取设备失败：\(error.localizedDescription)"
        trace("error \(op): \(text)")
        send(req == 0 ? ["op": "error", "error": text] : ["op": "reply", "req": req, "error": text])
    }
}

// ---------- 真实设备 ----------
// 在 work 上调用：到主线程发起，等回调回来
func wait<T>(_ seconds: Double, _ start: @escaping (@escaping (T?, Error?) -> Void) -> Void) throws -> T {
    let done = DispatchSemaphore(value: 0)
    let lock = NSLock()
    var value: T?, failure: Error?
    DispatchQueue.main.async {
        start { v, e in
            lock.lock(); value = v; failure = e; lock.unlock()
            done.signal()
        }
    }
    guard done.wait(timeout: .now() + seconds) == .success else { throw Failure("设备没有响应，请确认它已解锁") }
    lock.lock()
    defer { lock.unlock() }
    if let value = value { return value }
    throw failure.map { Failure("读取设备失败：\($0.localizedDescription)") } ?? Failure("读取设备失败")
}

struct CameraFile: DeviceFile {
    let file: ICCameraFile
    let handle: String, name: String, size: Int64, folder: String?, date: Date?
    init(_ file: ICCameraFile) {
        self.file = file
        name = file.name ?? file.originalFilename ?? "未命名"
        size = Int64(file.fileSize)
        folder = file.parentFolder?.name
        date = file.creationDate ?? file.exifCreationDate ?? file.fileCreationDate
        handle = String(file.ptpObjectHandle)
    }
    func read(_ each: (Data) throws -> Void) throws {
        var at: Int64 = 0
        while at < size {
            let from = at, count = min(8 << 20, size - at)
            let part: Data = try wait(40) { done in
                file.requestReadData(atOffset: off_t(from), length: off_t(count)) { done($0, $1) }
            }
            if part.isEmpty { break }
            at += Int64(part.count)
            try autoreleasepool { try each(part) }
        }
    }
    func thumbnail() throws -> Data {
        let small: Data? = try? wait(20) { done in
            file.requestThumbnailData(options: [.imageSourceThumbnailMaxPixelSize: 384]) { done($0, $1) }
        }
        if let small = small, let image = jpeg(small, side: 384) { return image }
        // 设备没给缩略图：文件不大就读原图来缩
        if size <= 32 << 20, !movies.contains((name as NSString).pathExtension.lowercased()), let image = jpeg(try data(), side: 384) { return image }
        throw Failure("没有缩略图")
    }
}

final class Camera: NSObject, Source, ICDeviceBrowserDelegate, ICCameraDeviceDelegate {
    // 以下状态只在主线程读写
    private let browser = ICDeviceBrowser()
    private var device: ICCameraDevice?
    private var ready = false    // 目录读完了
    private var asked = false    // 电脑在等列表
    private var blocked = false  // 已经提示过解锁，读到之后要主动通知
    private var changing = false

    func start() {
        browser.delegate = self
        if let mask = ICDeviceTypeMask(rawValue: ICDeviceTypeMask.camera.rawValue | ICDeviceLocationTypeMask.local.rawValue) {
            browser.browsedDeviceTypeMask = mask
        }
        browser.start()
        trace("browsing")
    }

    func list() throws {
        let files: [CameraFile]? = DispatchQueue.main.sync {
            guard let device = device, ready, !device.isAccessRestrictedAppleDevice else { asked = true; return nil }
            asked = false
            return (device.mediaFiles ?? []).compactMap { $0 as? ICCameraFile }.map(CameraFile.init)
        }
        if let files = files { return sendList(files) }
        DispatchQueue.main.async { self.checkLocked() }
    }

    // 设备上没有确认弹窗，Magpie 已经问过了
    func delete(_ files: [DeviceFile], req: Int) throws {
        let items = files.compactMap { ($0 as? CameraFile)?.file }
        let camera: ICCameraDevice? = DispatchQueue.main.sync { ready ? device : nil }
        guard let camera = camera, items.count == files.count else { throw Failure("设备没有准备好，请刷新后重试") }
        let lock = NSLock(), done = DispatchSemaphore(value: 0)
        var failed: Error?, reasons: [ICDeleteError] = []
        DispatchQueue.main.async {
            _ = camera.requestDeleteFiles(items, deleteFailed: { errors in
                lock.lock(); reasons += errors.keys; lock.unlock()
            }, completion: { result, error in
                trace("deleted \(result[.successful]?.count ?? 0) of \(items.count), \(error.map { "\($0)" } ?? "ok")")
                lock.lock(); failed = error; lock.unlock()
                done.signal()
            })
        }
        // 一次删很多要不少时间；最多等 10 分钟，其间一直报告还在进行
        var finished = false
        for _ in 0..<600 where !finished {
            finished = done.wait(timeout: .now() + 1) == .success
            if !finished { progress(req, 0) }
        }
        // 以设备目录为准，不只看回调：删掉的会从目录里消失，给它几秒更新
        let wanted = Set(items.map { ObjectIdentifier($0) })
        var left = items.count, cloud = false
        for _ in 0..<20 {
            (left, cloud) = DispatchQueue.main.sync {
                ((camera.mediaFiles ?? []).filter { wanted.contains(ObjectIdentifier($0)) }.count, camera.iCloudPhotosEnabled)
            }
            lock.lock(); let bad = failed != nil || !reasons.isEmpty; lock.unlock()
            if left == 0 || bad { break }
            Thread.sleep(forTimeInterval: 0.25)
        }
        lock.lock()
        defer { lock.unlock() }
        trace("left \(left), iCloud \(cloud), reasons \(reasons.map(\.rawValue))")
        if left == 0 { return }
        if left < items.count { throw Failure("只删除了部分文件（\(items.count - left) / \(items.count)），请刷新后核对") }
        if finished && failed == nil && reasons.isEmpty { return } // 系统说删掉了，只是目录还没更新
        if cloud { throw Failure("设备拒绝删除：它开着「iCloud 照片」，苹果不允许用数据线删除。请在设备上删除，或先关闭「设置 → 照片 → iCloud 照片」") }
        throw Failure("设备拒绝删除" + (failed.map { "：\($0.localizedDescription)" } ?? (finished ? "" : "：没有响应，请确认它已解锁")))
    }

    // 目录还没好：锁着就马上提示，否则等一会儿（照片多时读目录要一些时间）
    private func checkLocked() {
        guard asked, !ready, let device = device else { return }
        trace("waiting, locked \(device.isAccessRestrictedAppleDevice), \(device.contentCatalogPercentCompleted)%")
        if device.isAccessRestrictedAppleDevice || !device.hasOpenSession { return tellLocked(after: 3) }
        DispatchQueue.main.asyncAfter(deadline: .now() + 5) { self.checkLocked() }
    }
    private func tellLocked(after seconds: Double) {
        DispatchQueue.main.asyncAfter(deadline: .now() + seconds) {
            guard self.asked, !self.ready, let device = self.device else { return }
            guard device.isAccessRestrictedAppleDevice || !device.hasOpenSession else { return self.checkLocked() }
            self.asked = false
            self.blocked = true
            send(["op": "error", "error": lockedText])
        }
    }

    private func open() {
        guard let device = device, !device.hasOpenSession else { return }
        device.requestOpenSession()
    }

    private func becameReady() {
        guard let device = device, !device.isAccessRestrictedAppleDevice else { return }
        trace("ready, \(device.mediaFiles?.count ?? 0) files")
        ready = true
        if asked { work.async { handle(["op": "list"]) } }
        else if blocked { send(["op": "changed"]) }
        blocked = false
    }

    // 设备上新拍或删了照片：攒一秒再通知
    private func contentChanged() {
        guard ready, !changing else { return }
        changing = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) {
            self.changing = false
            if self.ready { send(["op": "changed"]) }
        }
    }

    // 找设备
    func deviceBrowser(_ browser: ICDeviceBrowser, didAdd device: ICDevice, moreComing: Bool) {
        let kind = device.productKind ?? ""
        trace("device \(device.name ?? "?") kind \(kind) vendor \(device.usbVendorID)")
        guard self.device == nil, let camera = device as? ICCameraDevice,
              device.usbVendorID == 0x05AC || ["iPhone", "iPad", "iPod"].contains(where: kind.hasPrefix) else { return }
        self.device = camera
        camera.delegate = self
        camera.mediaPresentation = .originalAssets // 要 HEIC 原片，不要转换过的 JPG
        send(["op": "hello", "v": 1, "platform": "ios", "name": device.name ?? "iPhone / iPad", "trash": true, "permanent": true, "usb": true])
        open()
    }
    func deviceBrowser(_ browser: ICDeviceBrowser, didRemove device: ICDevice, moreGoing: Bool) {
        if device === self.device { exit(0) }
    }

    // 会话
    func didRemove(_ device: ICDevice) { if device === self.device { exit(0) } }
    func device(_ device: ICDevice, didOpenSessionWithError error: Error?) {
        trace("session \(error.map { "\($0)" } ?? "open")")
        // 没解锁、没点信任时会失败，隔几秒再试
        if error != nil { DispatchQueue.main.asyncAfter(deadline: .now() + 3) { self.open() } }
    }
    func device(_ device: ICDevice, didCloseSessionWithError error: Error?) {
        trace("session closed")
        exit(3) // 由 Magpie 重新启动，重新连接
    }
    func deviceDidBecomeReady(withCompleteContentCatalog device: ICCameraDevice) { becameReady() }
    func cameraDeviceDidEnableAccessRestriction(_ device: ICDevice) { trace("locked") }
    func cameraDeviceDidRemoveAccessRestriction(_ device: ICDevice) {
        trace("unlocked")
        guard let camera = self.device else { return }
        if !camera.hasOpenSession { open() }
        else if camera.contentCatalogPercentCompleted >= 100 { becameReady() }
    }

    // 内容
    func cameraDevice(_ camera: ICCameraDevice, didAdd items: [ICCameraItem]) { contentChanged() }
    func cameraDevice(_ camera: ICCameraDevice, didRemove items: [ICCameraItem]) { contentChanged() }
    func cameraDevice(_ camera: ICCameraDevice, didRenameItems items: [ICCameraItem]) { contentChanged() }
    func cameraDevice(_ camera: ICCameraDevice, didReceiveThumbnail thumbnail: CGImage?, for item: ICCameraItem, error: Error?) {}
    func cameraDevice(_ camera: ICCameraDevice, didReceiveMetadata metadata: [AnyHashable: Any]?, for item: ICCameraItem, error: Error?) {}
    func cameraDeviceDidChangeCapability(_ camera: ICCameraDevice) {}
    func cameraDevice(_ camera: ICCameraDevice, didReceivePTPEvent eventData: Data) {}
}

// ---------- 测试用：把一个文件夹当成设备 ----------
struct LocalFile: DeviceFile {
    let url: URL
    let handle: String, name: String, size: Int64, folder: String?, date: Date?
    func read(_ each: (Data) throws -> Void) throws {
        let file = try FileHandle(forReadingFrom: url)
        defer { try? file.close() }
        while let part = try file.read(upToCount: 1 << 20), !part.isEmpty { try each(part) }
    }
    func thumbnail() throws -> Data {
        guard let image = jpeg(try data(), side: 384) else { throw Failure("没有缩略图") }
        return image
    }
}
final class FolderDevice: Source {
    let root: URL
    init(_ path: String) { root = URL(fileURLWithPath: path) }
    func start() { send(["op": "hello", "v": 1, "platform": "ios", "name": "测试 iPhone", "trash": true, "permanent": true, "usb": true]) }
    func delete(_ files: [DeviceFile], req: Int) throws {
        for case let file as LocalFile in files { try FileManager.default.removeItem(at: file.url) }
    }
    func list() throws {
        let keys: [URLResourceKey] = [.fileSizeKey, .isRegularFileKey, .contentModificationDateKey]
        let all = FileManager.default.enumerator(at: root, includingPropertiesForKeys: keys)?.allObjects as? [URL] ?? []
        sendList(try all.sorted { $0.path < $1.path }.enumerated().compactMap { i, url in
            let v = try url.resourceValues(forKeys: Set(keys))
            guard v.isRegularFile == true else { return nil }
            return LocalFile(url: url, handle: String(i + 1), name: url.lastPathComponent, size: Int64(v.fileSize ?? 0),
                             folder: url.deletingLastPathComponent().lastPathComponent, date: v.contentModificationDate)
        })
    }
}

// ---------- 启动 ----------
signal(SIGPIPE, SIG_IGN)
Thread.detachNewThread {
    while let head = readExactly(4) {
        let size = head.reduce(0) { $0 << 8 | Int($1) }
        guard size > 0, size <= 1 << 20, let body = readExactly(size),
              let m = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] else { break }
        if m["op"] as? String == "ping" { send(["op": "pong"]); continue }
        if m["op"] as? String == "cancel", let req = m["req"] as? Int {
            cancelLock.lock(); cancelled.insert(req); cancelLock.unlock()
            continue
        }
        work.async { handle(m) }
    }
    exit(0) // Magpie 关了
}
if let folder = ProcessInfo.processInfo.environment["MAGPIE_USB_FOLDER"] {
    let fake = FolderDevice(folder)
    source = fake
    fake.start()
} else {
    let camera = Camera()
    source = camera
    camera.start()
}
RunLoop.main.run()
