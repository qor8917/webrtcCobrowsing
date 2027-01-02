import CoreGraphics
import Foundation

/// One picture on its way from the extension to flutter_webrtc in the app (FlutterSocketConnectionFrameReader.m).
enum Frame {
  /// As lib/screen_share.dart ScreenQuality: no longer side than this, and even ones only.
  static func size(_ width: Int, _ height: Int, longest: Int = 1280) -> (Int, Int) {
    let by = max(1, Double(max(width, height)) / Double(longest))
    func even(_ side: Int) -> Int { Int(Double(side) / by / 2 + 1e-9) * 2 }
    return (even(width), even(height))
  }

  /// That reader takes up to 10 KB at first, and is lost when the next picture begins within them. What follows a JPEG's end
  /// is not looked at.
  static let least = 10 * 1024

  static func pack(jpeg: Data, width: Int, height: Int, orientation: UInt32) -> Data {
    var body = jpeg
    if body.count < least { body.append(Data(count: least - body.count)) }
    var all = Data("HTTP/1.1 200 OK\r\nContent-Length: \(body.count)\r\nBuffer-Width: \(width)\r\nBuffer-Height: \(height)\r\nBuffer-Orientation: \(orientation)\r\n\r\n".utf8)
    all.append(body)
    return all
  }
}
