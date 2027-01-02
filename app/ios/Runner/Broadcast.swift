import Flutter
import ReplayKit
import UIKit

/// The whole screen can be captured only by an extension of the app (ScreenBroadcast), which the person starts on a sheet of the
/// iPhone. It sends the pictures to flutter_webrtc in here; this only opens the sheet and passes on that it began or ended.
final class Broadcast {
  private var channel: FlutterMethodChannel?

  func connect(_ messenger: FlutterBinaryMessenger) {
    let made = FlutterMethodChannel(name: "cobrowse/share", binaryMessenger: messenger)
    channel = made
    made.setMethodCallHandler { call, result in
      switch call.method {
      case "ask": result(Self.ask())
      case "stop":
        Signal.stop.send()
        result(nil)
      case "state": result(UIScreen.main.isCaptured ? "screen is captured" : "screen is not captured")
      default: result(FlutterMethodNotImplemented)
      }
    }
    Signal.began.listen { [weak self] in self?.channel?.invokeMethod("began", arguments: nil) }
    Signal.ended.listen { [weak self] in self?.channel?.invokeMethod("ended", arguments: nil) }
  }

  /// false where there is no such sheet: the simulator.
  private static func ask() -> Bool {
    #if targetEnvironment(simulator)
      return false
    #else
      let picker = RPSystemBroadcastPickerView(frame: CGRect(x: 0, y: 0, width: 44, height: 44))
      picker.preferredExtension = (Bundle.main.bundleIdentifier ?? "") + ".ScreenBroadcast"
      picker.showsMicrophoneButton = false // the call has it
      guard let button = picker.subviews.compactMap({ $0 as? UIButton }).first else { return false }
      button.sendActions(for: .touchUpInside)
      return true
    #endif
  }
}
