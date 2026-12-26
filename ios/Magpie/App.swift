import PhotosUI
import SwiftUI

@main struct MagpieApp: App {
    @Environment(\.scenePhase) private var scene

    init() {
        try? FileManager.default.removeItem(at: Gallery.temporary) // 上次没传完留下的
    }
    var body: some Scene {
        WindowGroup {
            Home(hub: .shared).task {
                #if targetEnvironment(simulator)
                // tests/ios-sim.mjs 用：模拟器没有相机，配对码从环境变量来
                if let code = ProcessInfo.processInfo.environment["MAGPIE_PAIR"] { Hub.shared.pair(code) }
                #endif
            }
        }
        .onChange(of: scene) { phase in if phase == .active { Hub.shared.wake() } }
    }
}

private enum Tint {
    private static func pair(_ light: UInt32, _ dark: UInt32) -> Color {
        func color(_ hex: UInt32) -> UIColor {
            UIColor(red: CGFloat(hex >> 16 & 255) / 255, green: CGFloat(hex >> 8 & 255) / 255, blue: CGFloat(hex & 255) / 255, alpha: 1)
        }
        return Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? color(dark) : color(light) })
    }
    static let page = pair(0xf5f5f7, 0x000000), panel = pair(0xffffff, 0x1c1c1e), fill = pair(0xe8e8ed, 0x2c2c2e)
    static let text = pair(0x1d1d1f, 0xf5f5f7), second = pair(0x6e6e73, 0xa1a1a6), blue = pair(0x0071e3, 0x0a84ff)
    static let good = pair(0x248a3d, 0x30d158), warn = pair(0xc93400, 0xff9f0a)
}

private struct Pill: ButtonStyle {
    var primary = false
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.font(.body.weight(.medium)).frame(maxWidth: .infinity, minHeight: 50)
            .foregroundStyle(primary ? Color.white : Tint.text)
            .background(primary ? Tint.blue : Tint.fill, in: Capsule())
            .scaleEffect(configuration.isPressed ? 0.97 : 1)
            .animation(.easeOut(duration: 0.15), value: configuration.isPressed)
    }
}

private extension View {
    func card() -> some View {
        padding(20).frame(maxWidth: .infinity, alignment: .leading)
            .background(Tint.panel, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
            .shadow(color: .black.opacity(0.04), radius: 8, y: 4)
    }
}

struct Home: View {
    @ObservedObject var hub: Hub
    @State private var scanning = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Text("Magpie").font(.largeTitle.weight(.semibold)).tracking(-0.6).foregroundStyle(Tint.text).padding(.top, 24)
                status
                if hub.authorized { background }
                notes
            }
            .padding(.horizontal, 20).padding(.bottom, 40)
            .frame(maxWidth: 560).frame(maxWidth: .infinity)
        }
        .background(Tint.page.ignoresSafeArea())
        .sheet(isPresented: $scanning) { ScannerSheet { hub.pair($0) } }
    }

    private var dot: Color {
        switch hub.phase {
        case .online: return Tint.good
        case .offline: return Tint.warn
        default: return Tint.second
        }
    }
    private var status: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 10) {
                Circle().fill(dot).frame(width: 9, height: 9)
                Text(hub.title).font(.title2.weight(.semibold)).tracking(-0.3).foregroundStyle(Tint.text)
            }
            Text(hub.authorized ? hub.info : "先允许 Magpie 访问照片和视频，电脑才看得到它们。").font(.subheadline).monospacedDigit().foregroundStyle(Tint.second)
                .fixedSize(horizontal: false, vertical: true).padding(.bottom, 6)
            buttons
        }
        .card()
    }
    @ViewBuilder private var buttons: some View {
        if !hub.authorized {
            if hub.access == .notDetermined {
                Button("允许访问照片") { Task { await hub.authorize() } }.buttonStyle(Pill(primary: true))
            } else {
                Button("去设置里打开照片权限") { hub.openSettings() }.buttonStyle(Pill(primary: true))
            }
        } else {
            switch hub.phase {
            case .idle, .offline:
                if hub.saved != nil {
                    Button("连接上次的电脑") { hub.resume() }.buttonStyle(Pill(primary: true))
                    Button("扫码连接") { scanning = true }.buttonStyle(Pill())
                    Button("忘记这台电脑") { hub.forget() }.buttonStyle(Pill())
                } else { Button("扫码连接") { scanning = true }.buttonStyle(Pill(primary: true)) }
            case .connecting: Button("取消") { hub.pause() }.buttonStyle(Pill())
            case .online: Button("断开") { hub.pause() }.buttonStyle(Pill())
            }
            if hub.access == .limited { Button("选择可以共享的照片") { pickShared() }.buttonStyle(Pill()) }
        }
    }
    private var background: some View {
        VStack(alignment: .leading, spacing: 8) {
            Toggle(isOn: $hub.background) { Text("锁屏和切到后台时保持连接").font(.body).foregroundStyle(Tint.text) }.tint(Tint.blue)
            Text("连接期间会在后台播放一段无声音频，让系统不冻结 Magpie，会多用一点电。关掉后，离开 Magpie 就会断开，回来时自动重连。")
                .font(.footnote).foregroundStyle(Tint.second)
        }
        .card()
    }
    private var notes: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("手机和电脑要在同一个 Wi-Fi，只扫描自己电脑上的配对码。")
            Text("连接后，电脑可以浏览和保存你允许共享的照片和视频，包括其中的拍摄位置。只存在 iCloud 上的原件会先下载，可能用到流量。")
            Text("从电脑删除时，每次都要在手机上确认。删掉的在「最近删除」里保留 30 天；开着 iCloud 照片时，你的其他设备上也会一起删除。")
        }
        .font(.footnote).foregroundStyle(Tint.second).padding(.horizontal, 6)
    }
    private func pickShared() {
        guard let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first,
              let root = scene.windows.first?.rootViewController else { return }
        PHPhotoLibrary.shared().presentLimitedLibraryPicker(from: root)
    }
}
