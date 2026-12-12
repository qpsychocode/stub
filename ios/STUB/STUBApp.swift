import AVFoundation
import SwiftUI
import UIKit
import Vision
import VisionKit
import WebKit

@main
struct STUBApp: App {
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            ZStack {
                PhoneView().ignoresSafeArea(.container)
                // Keep ticket and chat contents out of the app switcher.
                if phase != .active {
                    Color(red: 0.08, green: 0.08, blue: 0.07).ignoresSafeArea()
                    Text("STUB").font(.title.bold()).foregroundStyle(.orange)
                }
            }
        }
    }
}

@MainActor
private struct PhoneView: UIViewControllerRepresentable {
    func makeCoordinator() -> Bridge { Bridge() }

    func makeUIViewController(context: Context) -> UIViewController {
        let controller = UIViewController()
        let bridge = context.coordinator
        bridge.presenter = controller
        guard let entry = bridge.entry else {
            let error = UILabel()
            error.text = "STUB · Build the iOS interface with npm run ios:build"
            error.numberOfLines = 0
            error.textAlignment = .center
            controller.view = error
            return controller
        }
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.userContentController.addScriptMessageHandler(bridge, contentWorld: .page, name: "stub")
        let browser = WKWebView(frame: .zero, configuration: config)
        browser.navigationDelegate = bridge
        browser.allowsLinkPreview = false
        browser.scrollView.contentInsetAdjustmentBehavior = .never
        browser.scrollView.bounces = false
        browser.isOpaque = false
        browser.backgroundColor = .systemBackground
        controller.view = browser
        browser.loadFileURL(entry, allowingReadAccessTo: entry.deletingLastPathComponent())
        return controller
    }

    func updateUIViewController(_ controller: UIViewController, context: Context) {}
}

@MainActor
private final class Bridge: NSObject, WKScriptMessageHandlerWithReply, WKNavigationDelegate, DataScannerViewControllerDelegate {
    let entry = Bundle.main.url(forResource: "index", withExtension: "html", subdirectory: "www")
    weak var presenter: UIViewController?
    private let connection = Connection()
    private var scanResult: CheckedContinuation<String, Error>?
    private var scanner: DataScannerViewController?

    private func local(_ url: URL?) -> Bool {
        guard let url, let entry, url.isFileURL else { return false }
        return url.resolvingSymlinksInPath() == entry.resolvingSymlinksInPath()
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction) async -> WKNavigationActionPolicy {
        let allowed = navigationAction.targetFrame?.isMainFrame == true && local(navigationAction.request.url)
        return allowed ? .allow : .cancel
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        finishScan(.failure(PhoneFailure.cancelled))
        if let entry { webView.loadFileURL(entry, allowingReadAccessTo: entry.deletingLastPathComponent()) }
    }

    func userContentController(_ userContentController: WKUserContentController,
                               didReceive message: WKScriptMessage) async -> (Any?, String?) {
        guard message.frameInfo.isMainFrame, local(message.webView?.url),
              let event = message.body as? JSONObject else { return (nil, "invalid") }
        do {
            if event["action"] as? String == "scan" {
                let text = try await scan()
                return (["text": text], nil)
            }
            return (try await connection.call(event), nil)
        } catch let error as PhoneFailure {
            return (nil, error.rawValue)
        } catch is URLError {
            return (nil, "offline")
        } catch {
            return (nil, "invalid")
        }
    }

    private func scan() async throws -> String {
        guard scanner == nil, DataScannerViewController.isSupported,
              await AVCaptureDevice.requestAccess(for: .video),
              DataScannerViewController.isAvailable, let presenter,
              presenter.presentedViewController == nil else { throw PhoneFailure.camera }
        let camera = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr])],
                                               qualityLevel: .balanced, recognizesMultipleItems: false)
        camera.delegate = self
        camera.title = "QR · STUB"
        camera.navigationItem.leftBarButtonItem = UIBarButtonItem(barButtonSystemItem: .cancel, target: self,
                                                                  action: #selector(cancelScan))
        let nav = UINavigationController(rootViewController: camera)
        nav.modalPresentationStyle = .fullScreen
        nav.isModalInPresentation = true
        scanner = camera
        return try await withCheckedThrowingContinuation { continuation in
            scanResult = continuation
            presenter.present(nav, animated: true) { [weak self] in
                do { try camera.startScanning() }
                catch { self?.finishScan(.failure(PhoneFailure.camera)) }
            }
        }
    }

    @objc private func cancelScan() { finishScan(.failure(PhoneFailure.cancelled)) }

    private func finishScan(_ result: Result<String, Error>) {
        guard let continuation = scanResult else { return }
        scanResult = nil
        scanner?.stopScanning()
        scanner = nil
        presenter?.dismiss(animated: true)
        continuation.resume(with: result)
    }

    func dataScanner(_ dataScanner: DataScannerViewController, didAdd addedItems: [RecognizedItem],
                     allItems: [RecognizedItem]) {
        for case .barcode(let code) in addedItems {
            if let text = code.payloadStringValue, text.hasPrefix("stub1|") {
                finishScan(.success(text))
                return
            }
        }
    }

    func dataScanner(_ dataScanner: DataScannerViewController, becameUnavailableWithError error: DataScannerViewController.ScanningUnavailable) {
        finishScan(.failure(PhoneFailure.camera))
    }
}
