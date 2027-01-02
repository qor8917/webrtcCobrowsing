import Foundation

/// Between the app and its extension, which are two programs: a name without any content.
enum Signal: String {
  case began, ended, stop

  private var name: CFString { "app.cobrowse.screen.\(rawValue)" as CFString }

  func send() {
    CFNotificationCenterPostNotification(CFNotificationCenterGetDarwinNotifyCenter(), CFNotificationName(name), nil, nil, true)
  }

  private static var heard: [String: () -> Void] = [:]

  func listen(_ then: @escaping () -> Void) {
    Self.heard[name as String] = then
    CFNotificationCenterAddObserver(
      CFNotificationCenterGetDarwinNotifyCenter(), nil,
      { _, _, name, _, _ in
        guard let key = name?.rawValue as String? else { return }
        DispatchQueue.main.async { Signal.heard[key]?() }
      }, name, nil, .deliverImmediately)
  }
}
