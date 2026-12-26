// 扫码。只收 Magpie 的配对码，别的二维码不理。
import AVFoundation
import SwiftUI

struct ScannerSheet: View {
    let found: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var problem: String?

    var body: some View {
        NavigationStack {
            ZStack {
                Color.black.ignoresSafeArea()
                if let problem {
                    Text(problem).foregroundStyle(.white).multilineTextAlignment(.center).padding(32)
                } else {
                    Camera(found: { code in dismiss(); found(code) }, problem: { problem = $0 }).ignoresSafeArea()
                    VStack {
                        Spacer()
                        Text("对准电脑上 Magpie 的二维码").font(.subheadline).foregroundStyle(.white)
                            .padding(.horizontal, 18).padding(.vertical, 11).background(.black.opacity(0.6), in: Capsule()).padding(.bottom, 36)
                    }
                }
            }
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } } }
            .toolbarColorScheme(.dark, for: .navigationBar)
        }
    }
}

private struct Camera: UIViewControllerRepresentable {
    let found: (String) -> Void
    let problem: (String) -> Void
    func makeUIViewController(context: Context) -> CameraController { CameraController(found, problem) }
    func updateUIViewController(_ controller: CameraController, context: Context) {}
}

private final class CameraController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
    private let found: (String) -> Void, problem: (String) -> Void
    private let session = AVCaptureSession()
    private let queue = DispatchQueue(label: "magpie.camera")
    private var preview: AVCaptureVideoPreviewLayer?
    private var done = false

    init(_ found: @escaping (String) -> Void, _ problem: @escaping (String) -> Void) {
        self.found = found
        self.problem = problem
        super.init(nibName: nil, bundle: nil)
    }
    required init?(coder: NSCoder) { nil }

    override func viewDidLoad() {
        super.viewDidLoad()
        AVCaptureDevice.requestAccess(for: .video) { ok in
            DispatchQueue.main.async { ok ? self.start() : self.problem("需要相机权限才能扫码。\n请到 设置 → 隐私与安全性 → 相机 打开 Magpie。") }
        }
    }
    private func start() {
        let output = AVCaptureMetadataOutput()
        guard let camera = AVCaptureDevice.default(for: .video), let input = try? AVCaptureDeviceInput(device: camera),
              session.canAddInput(input), session.canAddOutput(output) else { return problem("打不开相机，请稍后再试。") }
        session.addInput(input)
        session.addOutput(output)
        output.setMetadataObjectsDelegate(self, queue: .main)
        output.metadataObjectTypes = [.qr]
        let layer = AVCaptureVideoPreviewLayer(session: session)
        layer.videoGravity = .resizeAspectFill
        layer.frame = view.bounds
        view.layer.addSublayer(layer)
        preview = layer
        let session = session
        queue.async { session.startRunning() }
    }
    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        preview?.frame = view.bounds
    }
    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        let session = session
        queue.async { session.stopRunning() }
    }
    func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput objects: [AVMetadataObject], from connection: AVCaptureConnection) {
        guard !done, let code = objects.lazy.compactMap({ ($0 as? AVMetadataMachineReadableCodeObject)?.stringValue }).first(where: { Pairing.parse($0) != nil }) else { return }
        done = true
        UINotificationFeedbackGenerator().notificationOccurred(.success)
        found(code)
    }
}
