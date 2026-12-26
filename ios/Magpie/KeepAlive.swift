// iOS 会在切到后台几秒后冻结应用，连接随之断开；没有给“局域网长连接”用的后台模式。
// 唯一能一直运行的是“正在播放音频”，所以连着电脑时循环播放一段无声音频。
// 和别的声音混在一起，不会打断音乐，也不占用播放控件。用户可以在界面上关掉。
import AVFoundation

@MainActor final class KeepAlive {
    static let shared = KeepAlive()
    private var player: AVAudioPlayer?
    private var on = false

    private init() {
        // 来电、闹钟会让它停下，结束后接着放
        NotificationCenter.default.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { note in
            guard note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt == AVAudioSession.InterruptionType.ended.rawValue else { return }
            Task { @MainActor in KeepAlive.shared.play() }
        }
    }
    func set(_ on: Bool) {
        guard on != self.on else { return }
        self.on = on
        if on { return play() }
        player?.stop()
        player = nil
        try? AVAudioSession.sharedInstance().setActive(false)
    }
    private func play() {
        guard on else { return }
        do {
            try AVAudioSession.sharedInstance().setCategory(.playback, options: .mixWithOthers)
            try AVAudioSession.sharedInstance().setActive(true)
            if player == nil {
                player = try AVAudioPlayer(data: KeepAlive.silence)
                player?.numberOfLoops = -1
            }
            player?.play()
        } catch { NSLog("magpie: audio %@", error.localizedDescription) }
    }

    // 10 秒、8 kHz、16 位单声道的空白 WAV
    private static let silence: Data = {
        let rate: UInt32 = 8000, bytes = rate * 2 * 10
        var wav = Data()
        func put<T: FixedWidthInteger>(_ value: T) { withUnsafeBytes(of: value.littleEndian) { wav.append(contentsOf: $0) } }
        wav.append(contentsOf: Array("RIFF".utf8)); put(36 + bytes); wav.append(contentsOf: Array("WAVEfmt ".utf8))
        put(UInt32(16)); put(UInt16(1)); put(UInt16(1)); put(rate); put(rate * 2); put(UInt16(2)); put(UInt16(16))
        wav.append(contentsOf: Array("data".utf8)); put(bytes)
        wav.append(Data(count: Int(bytes)))
        return wav
    }()
}
