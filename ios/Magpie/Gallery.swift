// 相册。电脑只能引用上一次列出过的照片；读原件、删除之前都重新核对它没有变过。
//
// 给电脑的是「照片」里看到的那个版本：编辑过的（包括人像模式的虚化）给编辑后的，没编辑过的就是原片。
// 实况照片连同它的视频一起给。原件只在 iCloud 上时先下载。
import CryptoKit
import Photos
import UIKit
import UniformTypeIdentifiers

let fileMax: Int64 = 128 << 20 // 协议里单个文件最大 128 MiB；视频分段传，不受限制
private let pieceMax = 4 << 20

// 一项素材由哪些文件组成
private struct Parts {
    let main: PHAssetResource
    let live: PHAssetResource?
    let name: String
    let raw: Bool // RAW + JPEG：只传得走其中一个

    // 查一张照片由哪些文件组成是同步调用，要等系统的照片服务（assetsd）回答。它忙不过来时会几分钟不回应，
    // 所以放到单独的线程上限时等，别把整个连接拖住。大小也在这里一起取
    private static let queue = DispatchQueue(label: "magpie.parts", attributes: .concurrent)
    static func of(_ asset: PHAsset, seconds: Double = 20) async throws -> (parts: Parts, size: Int64, live: Int64?) {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<(parts: Parts, size: Int64, live: Int64?), Error>) in
            let once = Once(continuation)
            DispatchQueue.global().asyncAfter(deadline: .now() + seconds) { once.finish(.failure(Slow())) }
            queue.async {
                autoreleasepool {
                    guard let parts = Parts(asset) else { return once.finish(.failure(Failure("照片已变动，请刷新"))) }
                    once.finish(.success((parts, declaredSize(parts.main), parts.live.map(declaredSize))))
                }
            }
        }
    }
    struct Slow: LocalizedError { var errorDescription: String? { "手机的照片服务正忙，没有回应，请过一会儿再试" } }

    private init?(_ asset: PHAsset) {
        let all = PHAssetResource.assetResources(for: asset)
        func pick(_ types: [PHAssetResourceType]) -> PHAssetResource? {
            for type in types { if let found = all.first(where: { $0.type == type }) { return found } }
            return nil
        }
        let video = asset.mediaType == .video
        guard let main = pick(video ? [.fullSizeVideo, .video] : [.fullSizePhoto, .photo]) else { return nil }
        self.main = main
        live = !video && asset.mediaSubtypes.contains(.photoLive) ? pick([.fullSizePairedVideo, .pairedVideo]) : nil
        raw = all.contains { $0.type == .alternatePhoto }
        // 编辑后的文件都叫 FullSizeRender，名字用原片的，扩展名用它自己的
        let original = (pick(video ? [.video] : [.photo]) ?? main).originalFilename as NSString
        var ext = (main.originalFilename as NSString).pathExtension
        if ext.isEmpty { ext = UTType(main.uniformTypeIdentifier)?.preferredFilenameExtension ?? "" }
        let stem = original.deletingPathExtension
        name = (stem.isEmpty ? "未命名" : stem) + (ext.isEmpty ? "" : "." + ext)
    }
}

// PhotoKit 没有公开的“文件大小”，只能这样取；哪天系统改了就返回 0，由调用方实际读一遍来量
private func declaredSize(_ resource: PHAssetResource) -> Int64 {
    guard resource.responds(to: NSSelectorFromString("fileSize")) || class_getInstanceVariable(PHAssetResource.self, "_fileSize") != nil else { return 0 }
    return (resource.value(forKey: "fileSize") as? NSNumber)?.int64Value ?? 0
}

// 逐张查文件名和大小很慢（几万张要几十秒），查过的记下来，下次连接就快了
final class Notes: @unchecked Sendable {
    struct Note: Codable { var name: String; var size: Int64; var live: Int64? }
    static let shared = Notes()
    private let file = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("photos-v1.json")
    private let lock = NSLock()
    private var notes: [String: Note]
    private init() { notes = (try? JSONDecoder().decode([String: Note].self, from: Data(contentsOf: file))) ?? [:] }
    subscript(key: String) -> Note? {
        get { lock.lock(); defer { lock.unlock() }; return notes[key] }
        set { lock.lock(); defer { lock.unlock() }; notes[key] = newValue }
    }
    func save(keeping keys: Set<String>? = nil) {
        lock.lock()
        if let keys { notes = notes.filter { keys.contains($0.key) } }
        let copy = notes
        lock.unlock()
        if let data = try? JSONEncoder().encode(copy) { try? data.write(to: file, options: .atomic) }
    }
}

final class Gallery: NSObject, PHPhotoLibraryChangeObserver, @unchecked Sendable {
    private struct Item { let local: String; let stamp: Int64; let key: String; let name: String; let size: Int64; let live: Int64?; let video: Bool }

    private let onChange: @Sendable () -> Void
    private let lock = NSLock()
    private var items: [String: Item] = [:]
    private var fetched: PHFetchResult<PHAsset>?
    private var clips: [(id: String, url: URL)] = [] // 正在一段一段传的视频，最多两个；只在逐个处理的请求里用
    private var skipped = 0 // 连续几次有照片没准备好
    private var unread = 0
    private var known: String?
    private let timer = DispatchSource.makeTimerSource(queue: DispatchQueue(label: "magpie.gallery", qos: .utility))
    private let folder: URL

    static let temporary = FileManager.default.temporaryDirectory.appendingPathComponent("magpie", isDirectory: true)

    init(onChange: @escaping @Sendable () -> Void) {
        self.onChange = onChange
        folder = Gallery.temporary.appendingPathComponent(UUID().uuidString, isDirectory: true)
        super.init()
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        PHPhotoLibrary.shared().register(self)
        // 系统的变化通知不一定来，自己也隔一会儿看一眼
        timer.schedule(deadline: .now() + 20, repeating: 20, leeway: .seconds(3))
        timer.setEventHandler { [weak self] in self?.look() }
        timer.resume()
    }
    func close() {
        timer.cancel()
        PHPhotoLibrary.shared().unregisterChangeObserver(self)
        try? FileManager.default.removeItem(at: folder)
    }

    private func locked<T>(_ body: () throws -> T) rethrows -> T {
        lock.lock()
        defer { lock.unlock() }
        return try body()
    }
    func photoLibraryDidChange(_ change: PHChange) {
        let mine: Bool = locked {
            guard let old = fetched, let details = change.changeDetails(for: old) else { return false }
            fetched = details.fetchResultAfterChanges
            return true
        }
        NSLog("magpie: photos changed, relevant %d", mine ? 1 : 0)
        if mine { onChange() }
    }

    // 总数，加上最近改动的那一张：够看出增删改，又很快
    private static func summary() -> String {
        let latest = PHFetchOptions()
        latest.sortDescriptors = [NSSortDescriptor(key: "modificationDate", ascending: false)]
        latest.fetchLimit = 1
        let last = PHAsset.fetchAssets(with: latest).firstObject.map { "\($0.localIdentifier)|\(stamp($0))" }
        return "\(PHAsset.fetchAssets(with: nil).count)|\(last ?? "")"
    }
    private func look() {
        guard let before = locked({ known }) else { return } // 还没列过
        let now = Gallery.summary()
        guard now != before else { return }
        locked { known = now }
        NSLog("magpie: found changes")
        onChange()
    }

    // ---------- 索引 ----------
    private static func stamp(_ asset: PHAsset) -> Int64 { Int64((asset.modificationDate ?? asset.creationDate ?? .distantPast).timeIntervalSince1970 * 1000) }

    // 一张照片可以在好几个相簿里，电脑端每张只有一个相册：取第一个自建相簿
    private func albums() -> [String: String] {
        var found: [String: String] = [:]
        PHAssetCollection.fetchAssetCollections(with: .album, subtype: .any, options: nil).enumerateObjects { album, _, _ in
            guard let title = album.localizedTitle, !title.isEmpty else { return }
            PHAsset.fetchAssets(in: album, options: nil).enumerateObjects { asset, _, _ in
                if found[asset.localIdentifier] == nil { found[asset.localIdentifier] = title }
            }
        }
        return found
    }

    // 返回照片和视频各多少
    func list(_ link: Link, limited: Bool) async throws -> (photos: Int, videos: Int) {
        try await link.send(["op": "begin", "limited": limited])
        let options = PHFetchOptions()
        options.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: false)]
        options.predicate = NSPredicate(format: "mediaType == %d OR mediaType == %d", PHAssetMediaType.image.rawValue, PHAssetMediaType.video.rawValue)
        let summary = Gallery.summary()
        let result = PHAsset.fetchAssets(with: options)
        locked {
            fetched = result
            known = summary
        }
        let albums = albums()
        NSLog("magpie: albums read")
        var slow = false
        var next: [String: Item] = [:], keys = Set<String>(), page: [[String: Any]] = [], videos = 0, missing = 0
        NSLog("magpie: listing %d assets", result.count)
        for index in 0..<result.count {
            let asset = result.object(at: index)
            let stamp = Gallery.stamp(asset), key = "\(asset.localIdentifier)|\(stamp)", video = asset.mediaType == .video
            guard let note = await note(asset, key: key, slow: &slow) else {
                missing += 1
                continue
            }
            keys.insert(key)
            let id = "\(key)|\(note.size)"
            next[id] = Item(local: asset.localIdentifier, stamp: stamp, key: key, name: note.name, size: note.size, live: note.live, video: video)
            if video { videos += 1 }
            var entry: [String: Any] = ["id": id, "name": note.name, "size": note.size,
                "album": albums[asset.localIdentifier] ?? (asset.mediaSubtypes.contains(.photoScreenshot) ? "截屏" : "图库")]
            if let live = note.live { entry["live"] = live }
            if let date = asset.creationDate, date.timeIntervalSince1970 > 0 { entry["time"] = Int64(date.timeIntervalSince1970 * 1000) }
            page.append(entry)
            if page.count == 300 {
                locked { items.merge(next) { $1 } } // 电脑边收边显示，已经发出去的马上就能预览
                try await link.send(["op": "page", "items": page])
                page = []
            }
        }
        locked { items = next }
        if !page.isEmpty { try await link.send(["op": "page", "items": page]) }
        try await link.send(["op": "end"])
        NSLog("magpie: list sent")
        Notes.shared.save(keeping: keys)
        NSLog("magpie: listed %d, not ready %d", next.count, missing)
        // 刚拍的照片系统可能还没处理完，这次先跳过，过一会儿让电脑再读一次
        skipped = missing > 0 && missing >= unread ? skipped + 1 : 0 // 每次都有进展就一直读下去
        unread = missing
        if missing > 0 && skipped <= 8 {
            let again = onChange
            DispatchQueue.global().asyncAfter(deadline: .now() + 10) { again() }
        }
        return (next.count - videos, videos)
    }
    // slow：照片服务这一轮已经没回应过，剩下没查过的都留到下次，不一张张地等
    private func note(_ asset: PHAsset, key: String, slow: inout Bool) async -> Notes.Note? {
        if let known = Notes.shared[key] { return known }
        if slow { return nil }
        let found: (parts: Parts, size: Int64, live: Int64?)
        do { found = try await Parts.of(asset, seconds: 5) } catch {
            slow = error is Parts.Slow
            NSLog("magpie: no answer for %@, slow %d", asset.localIdentifier, slow ? 1 : 0)
            return nil
        }
        let parts = found.parts
        var size = found.size
        if size <= 0 { size = await measure(parts.main) }
        guard size > 0 else { return nil } // 不记下来，下次重新看
        var live = found.live
        if let known = live, known <= 0, let resource = parts.live { live = await measure(resource) }
        if let known = live, known <= 0 || known > fileMax { live = nil }
        let note = Notes.Note(name: parts.name, size: size, live: live)
        Notes.shared[key] = note
        return note
    }
    private func measure(_ resource: PHAssetResource) async -> Int64 {
        // 一定要限时：系统对没准备好的照片可能一直不回应，不能让一张照片拖住整个相册
        guard let url = try? await export(resource, size: 0, network: false, seconds: 5, progress: {}) else {
            NSLog("magpie: size unknown for %@", resource.originalFilename)
            return 0
        }
        defer { try? FileManager.default.removeItem(at: url) }
        NSLog("magpie: measured %@ %lld", resource.originalFilename, Gallery.length(url))
        return Gallery.length(url)
    }
    private static func length(_ url: URL) -> Int64 {
        ((try? FileManager.default.attributesOfItem(atPath: url.path))?[.size] as? NSNumber)?.int64Value ?? 0
    }

    // ---------- 读取 ----------
    private func find(_ id: String, verify: Bool = true) throws -> (Item, PHAsset) {
        guard let item = locked({ items[id] }), let asset = PHAsset.fetchAssets(withLocalIdentifiers: [item.local], options: nil).firstObject,
              !verify || Gallery.stamp(asset) == item.stamp else { throw Failure("照片已变动，请刷新") }
        return (item, asset)
    }

    func jpeg(_ id: String, edge: CGFloat, progress: @escaping @Sendable () -> Void) async throws -> Data {
        let (_, asset) = try find(id, verify: false)
        let image: UIImage
        do { image = try await render(asset, edge, .highQualityFormat, progress) }
        catch { image = try await render(asset, edge, .fastFormat, progress) } // 没网、原件又在 iCloud：有小图就先给小图
        guard let data = image.jpegData(compressionQuality: edge > 500 ? 0.9 : 0.8) else { throw Failure("无法生成预览") }
        return data
    }
    private func render(_ asset: PHAsset, _ edge: CGFloat, _ mode: PHImageRequestOptionsDeliveryMode, _ progress: @escaping @Sendable () -> Void) async throws -> UIImage {
        let options = PHImageRequestOptions()
        options.deliveryMode = mode
        options.resizeMode = .exact
        options.isNetworkAccessAllowed = mode != .fastFormat
        options.progressHandler = { _, _, _, _ in progress() }
        return try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<UIImage, Error>) in
            let once = Once(continuation)
            PHImageManager.default().requestImage(for: asset, targetSize: CGSize(width: edge, height: edge), contentMode: .aspectFit, options: options) { image, info in
                if let image { once.finish(.success(image)) }
                else { once.finish(.failure(info?[PHImageErrorKey] as? Error ?? Failure("无法生成预览"))) }
            }
        }
    }

    // 把原件写成临时文件：多大都不占内存，也能从中间读一段
    private func export(_ resource: PHAssetResource, size: Int64, network: Bool = true, seconds: Double? = nil, progress: @escaping @Sendable () -> Void) async throws -> URL {
        let free = (try? folder.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey]))?.volumeAvailableCapacityForImportantUsage ?? .max
        guard free > size + 200 << 20 else { throw Failure("手机存储空间不足，读不出这个文件") }
        let url = folder.appendingPathComponent(UUID().uuidString)
        let options = PHAssetResourceRequestOptions()
        options.isNetworkAccessAllowed = network
        options.progressHandler = { _ in progress() }
        do {
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
                let once = Once(continuation)
                if let seconds { DispatchQueue.global().asyncAfter(deadline: .now() + seconds) { once.finish(.failure(Failure("系统没有回应"))) } }
                PHAssetResourceManager.default().writeData(for: resource, toFile: url, options: options) { error in
                    once.finish(error.map { .failure($0) } ?? .success(()))
                }
            }
        } catch {
            try? FileManager.default.removeItem(at: url)
            throw Failure("读不到原件：\(error.localizedDescription)。如果它只存在 iCloud 上，请检查手机的网络")
        }
        return url
    }
    // 系统报的大小和实际不符（少见）：记下实际大小，让电脑重新读一次列表
    private func check(_ url: URL, _ item: Item, live: Bool) throws {
        let actual = Gallery.length(url)
        guard actual != (live ? item.live : item.size) else { return }
        try? FileManager.default.removeItem(at: url)
        if var note = Notes.shared[item.key], actual > 0 {
            if live { note.live = actual <= fileMax ? actual : nil } else { note.size = actual }
            Notes.shared[item.key] = note
            Notes.shared.save()
            onChange()
        }
        throw Failure("「\(item.name)」的信息刚刚更新，请再试一次")
    }

    func original(_ link: Link, req: Int, id: String, live: Bool) async throws {
        let (item, asset) = try find(id)
        let parts = try await Parts.of(asset).parts
        guard let resource = live ? parts.live : parts.main, let size = live ? item.live : item.size else { throw Failure("这张照片没有实况视频") }
        guard size <= fileMax else { throw Failure("原图超出大小限制") }
        let url = try await export(resource, size: size) { link.progress(req) }
        defer { try? FileManager.default.removeItem(at: url) }
        try check(url, item, live: live)
        let data = try Data(contentsOf: url, options: .alwaysMapped)
        try await link.send(["req": req, "sha256": hex(SHA256.hash(data: data))], data)
    }

    // 视频的一段。电脑按顺序要；第一段来时把整个视频备好，最后一段发完就删
    func chunk(_ link: Link, req: Int, id: String, at: Int64, length: Int) async throws {
        let (item, asset) = try find(id)
        guard item.video, length >= 1, length <= pieceMax, at >= 0, at <= item.size - Int64(length) else { throw Failure("无效的读取范围") }
        let url: URL
        if let ready = clips.first(where: { $0.id == id }) { url = ready.url } else {
            while clips.count > 1 { try? FileManager.default.removeItem(at: clips.removeFirst().url) }
            let parts = try await Parts.of(asset).parts
            url = try await export(parts.main, size: item.size) { link.progress(req) }
            try check(url, item, live: false)
            clips.append((id, url))
        }
        let file = try FileHandle(forReadingFrom: url)
        defer { try? file.close() }
        try file.seek(toOffset: UInt64(at))
        guard let data = try file.read(upToCount: length), data.count == length else { throw Failure("视频已变动，请刷新") }
        try await link.send(["req": req, "sha256": hex(SHA256.hash(data: data))], data)
        if at + Int64(length) == item.size {
            clips.removeAll { $0.id == id }
            try? FileManager.default.removeItem(at: url)
        }
    }

    // ---------- 删除 ----------
    // 全部核对过才交给系统确认；有一项不对就整批取消
    func forTrash(_ records: [[String: Any]], progress: @escaping @Sendable () -> Void) async throws -> [PHAsset] {
        guard (1...1000).contains(records.count) else { throw Failure("无效的照片数量") }
        var assets: [PHAsset] = []
        for record in records {
            let (item, asset) = try find(record["id"] as? String ?? "")
            guard asset.canPerform(.delete) else { throw Failure("系统不允许删除「\(item.name)」，已取消") }
            if let expected = record["sha256"] as? String { // 移动：电脑那份必须和现在的原件一致，而且没有落下别的文件
                let parts = try await Parts.of(asset).parts
                progress()
                if parts.raw { throw Failure("「\(item.name)」是 RAW + JPEG，电脑上只存了一份，请用复制。已取消删除") }
                if asset.representsBurst { throw Failure("「\(item.name)」是一组连拍，电脑上只存了一张，请用复制。已取消删除") }
                if parts.live != nil && item.live == nil { throw Failure("「\(item.name)」的实况视频没有存到电脑，请用复制。已取消删除") }
                let url = try await export(parts.main, size: item.size, progress: progress)
                defer { try? FileManager.default.removeItem(at: url) }
                guard try digest(url, progress) == expected else { throw Failure("原图已变化，已取消删除") }
            }
            assets.append(asset)
        }
        return assets
    }
    private func digest(_ url: URL, _ progress: () -> Void) throws -> String {
        let file = try FileHandle(forReadingFrom: url)
        defer { try? file.close() }
        var hash = SHA256()
        while try autoreleasepool(invoking: {
            guard let part = try file.read(upToCount: 1 << 20), !part.isEmpty else { return false }
            hash.update(data: part)
            progress()
            return true
        }) {}
        return hex(hash.finalize())
    }

    // 系统会弹窗确认；删掉的在「最近删除」里保留 30 天。点了“不允许”返回 false
    static func delete(_ assets: [PHAsset]) async throws -> Bool {
        do {
            try await PHPhotoLibrary.shared().performChanges { PHAssetChangeRequest.deleteAssets(assets as NSArray) }
            return true
        } catch let error as PHPhotosError where error.code == .userCancelled {
            return false
        } catch { throw Failure("系统没有完成删除：\(error.localizedDescription)") }
    }
}
