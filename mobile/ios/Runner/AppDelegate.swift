import Flutter
import UIKit

@main
@objc class AppDelegate: FlutterAppDelegate, FlutterImplicitEngineDelegate {
  static var initialSharedFile: [String: Any]?
  static var shareChannel: MethodChannel?

  override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }

  func didInitializeImplicitFlutterEngine(_ engineBridge: FlutterImplicitEngineBridge) {
    GeneratedPluginRegistrant.register(with: engineBridge.pluginRegistry)
    let channel = FlutterMethodChannel(
      name: "com.velaspool.app/share",
      binaryMessenger: engineBridge.applicationRegistrar.messenger()
    )
    channel.setMethodCallHandler { call, result in
      if call.method == "getInitialSharedFile" {
        result(AppDelegate.initialSharedFile)
        AppDelegate.initialSharedFile = nil
      } else {
        result(FlutterMethodNotImplemented)
      }
    }
    AppDelegate.shareChannel = channel
  }

  static func handleIncomingFileUrl(_ url: URL) {
    guard url.isFileURL else { return }
    let fileName = url.lastPathComponent
    let tempUrl = FileManager.default.temporaryDirectory
      .appendingPathComponent("shared-\(Int(Date().timeIntervalSince1970))-\(fileName)")

    let needsAccess = url.startAccessingSecurityScopedResource()
    defer {
      if needsAccess { url.stopAccessingSecurityScopedResource() }
    }

    do {
      if FileManager.default.fileExists(atPath: tempUrl.path) {
        try FileManager.default.removeItem(at: tempUrl)
      }
      try FileManager.default.copyItem(at: url, to: tempUrl)
      let attrs = try FileManager.default.attributesOfItem(atPath: tempUrl.path)
      let size = (attrs[.size] as? NSNumber)?.intValue ?? 0
      let payload: [String: Any] = [
        "path": tempUrl.path,
        "name": fileName,
        "size": size
      ]
      if let channel = AppDelegate.shareChannel {
        channel.invokeMethod("onSharedFile", arguments: payload)
      } else {
        AppDelegate.initialSharedFile = payload
      }
    } catch {
      // Ignore inaccessible file URLs
    }
  }
}
