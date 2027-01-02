import Foundation

/// To the app: a socket in the folder that both may use, where flutter_webrtc waits (FlutterBroadcastScreenCapturer.m).
final class AppLine {
  private var socket: Int32 = -1
  var isOpen: Bool { socket >= 0 }

  static var path: String? {
    guard let group = Bundle.main.object(forInfoDictionaryKey: "RTCAppGroupIdentifier") as? String else { return nil }
    return FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)?.appendingPathComponent("rtc_SSFD").path
  }

  func open(patience: TimeInterval, path: String? = AppLine.path) -> Bool {
    guard let path else { return false }
    let until = Date().addingTimeInterval(patience)
    repeat {
      if connect(path) { return true }
      Thread.sleep(forTimeInterval: 0.2)
    } while Date() < until
    return false
  }

  private func connect(_ path: String) -> Bool {
    var to = sockaddr_un()
    to.sun_family = sa_family_t(AF_UNIX)
    let room = MemoryLayout.size(ofValue: to.sun_path), bytes = Array(path.utf8)
    guard bytes.count < room else { return false }
    withUnsafeMutableBytes(of: &to.sun_path) { $0.copyBytes(from: bytes) }
    let made = Darwin.socket(AF_UNIX, SOCK_STREAM, 0)
    guard made >= 0 else { return false }
    var on: Int32 = 1
    setsockopt(made, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))
    var wait = timeval(tv_sec: 3, tv_usec: 0) // an app that hangs takes nothing
    setsockopt(made, SOL_SOCKET, SO_SNDTIMEO, &wait, socklen_t(MemoryLayout<timeval>.size))
    let done = withUnsafePointer(to: &to) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.connect(made, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) } }
    guard done == 0 else { Darwin.close(made); return false }
    socket = made
    return true
  }

  func send(_ data: Data) -> Bool {
    let all = data.withUnsafeBytes { raw -> Bool in
      var at = 0
      while at < raw.count {
        let n = Darwin.write(socket, raw.baseAddress! + at, raw.count - at)
        if n <= 0 { if n < 0, errno == EINTR { continue }; return false }
        at += n
      }
      return true
    }
    if !all { close() }
    return all
  }

  func close() {
    if socket >= 0 { Darwin.close(socket) }
    socket = -1
  }
}
