import AVFAudio
import CallKit
import Flutter
import PushKit
import UIKit

/// Being called while the app is closed: our server wakes it through Apple (server/apns.js), and the iPhone shows its own
/// screen of an incoming call, over the lock screen too. Needs a build with Apple's push (a paid account); without one no token
/// ever comes, and only the page rings (lib/ringing.dart, web/phone.html).
final class Calls: NSObject {
  static let shared = Calls()

  struct Call: Equatable {
    let id: String, side: String, name: String
  }

  private let registry = PKPushRegistry(queue: .main)
  private lazy var provider: CXProvider = {
    let c = CXProviderConfiguration()
    c.supportsVideo = true
    c.maximumCallGroups = 1
    c.maximumCallsPerCallGroup = 1
    c.supportedHandleTypes = [.generic]
    let made = CXProvider(configuration: c)
    made.setDelegate(self, queue: .main)
    return made
  }()

  private let store = RingStore()
  private var ringing: [UUID: Call] = [:]
  private var over: Set<UUID> = [] // a late push must not ring for these again
  private var silence: [UUID: DispatchWorkItem] = [:]
  private var answered: (UUID, Call)?
  private var channel: FlutterMethodChannel?
  private var pageStarted = false
  private var handed: [String: Any]?
  private var waitedForToken = false

  /// The server says it again every 20 seconds while it rings.
  static let silent: TimeInterval = 45

  /// At every start, also one in the background: what Apple brings comes right after.
  func start() {
    registry.delegate = self
    registry.desiredPushTypes = [.voIP]
    NotificationCenter.default.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in self?.hand() }
  }

  /// The iPhone's own screen rings: the page need not.
  var rings: Bool { !ringing.isEmpty }

  func connect(_ messenger: FlutterBinaryMessenger) {
    let made = FlutterMethodChannel(name: "cobrowse/ring", binaryMessenger: messenger)
    channel = made
    made.setMethodCallHandler { [weak self] call, result in
      guard let self else { return result(nil) }
      switch call.method {
      case "launch":
        self.pageStarted = true
        result(self.handed)
        self.handed = nil
      case "device":
        if let a = call.arguments as? [String: Any], let side = a["as"] as? String, let origin = a["origin"] as? String { self.store.setOrigin(side, origin) }
        self.device(result)
      case "full": result(nil) // nothing to allow: a call is always the whole screen
      default: result(FlutterMethodNotImplemented)
      }
    }
  }

  /// Where the server finds this phone. Apple's answer takes a moment after the first start; without push in the build it never comes.
  private func device(_ result: @escaping FlutterResult, tries: Int = 10) {
    let token = registry.pushToken(for: .voIP)?.map { String(format: "%02x", $0) }.joined()
    if token == nil, !waitedForToken, tries > 0 {
      return DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { self.device(result, tries: tries - 1) }
    }
    waitedForToken = true
    var m: [String: Any] = ["key": store.key, "full": true, "ios": Self.way]
    if let token { m["token"] = token }
    result(m)
  }

  /// Which of Apple's two servers knows this build: one signed for development has its paper in it.
  static let way: String = {
    guard let file = Bundle.main.path(forResource: "embedded", ofType: "mobileprovision"), let raw = FileManager.default.contents(atPath: file) else { return "production" }
    return way(in: raw)
  }()
  static func way(in profile: Data) -> String {
    let text = String(decoding: profile, as: UTF8.self)
    guard let at = text.range(of: "<key>aps-environment</key>") else { return "production" }
    return text[at.upperBound...].prefix(60).contains("development") ? "sandbox" : "production"
  }

  /// The page has answered, declined, or seen that it is over, while it was in front.
  func pageStopped() {
    guard UIApplication.shared.applicationState == .active else { return } // it only went out of sight: the iPhone rings on
    for id in ringing.keys { stop(id, .answeredElsewhere) }
  }

  private func stop(_ id: UUID, _ why: CXCallEndedReason) {
    guard ringing.removeValue(forKey: id) != nil else { return }
    silence.removeValue(forKey: id)?.cancel()
    over.insert(id)
    provider.reportCall(with: id, endedAt: nil, reason: why)
  }

  private func waitForMore(_ id: UUID) {
    silence[id]?.cancel()
    let gone = DispatchWorkItem { [weak self] in self?.stop(id, .unanswered) }
    silence[id] = gone
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.silent, execute: gone)
  }

  /// An answered call goes to the page once the app is in front: no page gets the camera before that. From there on it is the
  /// page's call; the iPhone's own would hold on to the sound.
  private func hand() {
    guard let (id, call) = answered, UIApplication.shared.applicationState == .active else { return }
    answered = nil
    over.insert(id)
    provider.reportCall(with: id, endedAt: nil, reason: .remoteEnded)
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { // it lets go of the microphone first
      var m: [String: Any] = ["call": call.id, "as": call.side, "accept": true]
      m["origin"] = self.store.origin(call.side)
      if self.pageStarted { self.channel?.invokeMethod("call", arguments: m) } else { self.handed = m }
    }
  }
}

extension Calls: PKPushRegistryDelegate {
  func pushRegistry(_ registry: PKPushRegistry, didUpdate credentials: PKPushCredentials, for type: PKPushType) {
    // rare: Apple gave the app a new address. The page says so as well, the next time it is open
    let token = credentials.token.map { String(format: "%02x", $0) }.joined()
    for side in ["agent", "customer"] where store.origin(side) != nil {
      store.post(side, "device", ["app": ["token": token, "key": store.key, "ios": Self.way]])
    }
  }

  /// Apple closes an app that is woken and shows no call, and after a few times wakes it no more: so each push shows one,
  /// if only for a moment.
  func pushRegistry(_ registry: PKPushRegistry, didReceiveIncomingPushWith payload: PKPushPayload, for type: PKPushType, completion: @escaping () -> Void) {
    let m = (payload.dictionaryPayload["m"] as? String).flatMap(store.open)
    let id = (m?["call"] as? String).flatMap(UUID.init(uuidString:)) ?? UUID()
    let name = m?["name"] as? String ?? ""
    let update = CXCallUpdate()
    update.remoteHandle = CXHandle(type: .generic, value: name.isEmpty ? "상담 전화" : name)
    update.localizedCallerName = name.isEmpty ? "상담 전화" : name
    update.hasVideo = true // behind the lock screen the iPhone then asks to be unlocked, and opens the app
    update.supportsHolding = false
    update.supportsGrouping = false
    update.supportsUngrouping = false
    update.supportsDTMF = false

    let call = m.flatMap { m in (m["as"] as? String).map { Call(id: m["call"] as? String ?? "", side: $0, name: name) } }
    let wanted = m?["type"] as? String == "ring" && call != nil && !over.contains(id)
    let taken = answered?.0 == id
    if wanted, !taken {
      ringing[id] = call
      waitForMore(id)
    }
    provider.reportNewIncomingCall(with: id, update: update) { [weak self] error in
      defer { completion() }
      guard let self else { return }
      if wanted {
        // said again: it rings already. Anything else (do not disturb) and nothing rings
        if let code = (error as? CXErrorCodeIncomingCallError)?.code, code != .callUUIDAlreadyExists {
          self.ringing[id] = nil
          self.silence.removeValue(forKey: id)?.cancel()
        }
        return
      }
      let why: CXCallEndedReason = m?["reason"] as? String == "missed" ? .unanswered : .answeredElsewhere
      if self.answered?.0 == id { self.answered = nil }
      self.ringing[id] = nil
      self.silence.removeValue(forKey: id)?.cancel()
      self.over.insert(id)
      self.provider.reportCall(with: id, endedAt: nil, reason: why)
    }
  }
}

extension Calls: CXProviderDelegate {
  func providerDidReset(_ provider: CXProvider) {
    silence.values.forEach { $0.cancel() }
    silence = [:]
    ringing = [:]
    answered = nil
  }

  func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
    guard let call = ringing.removeValue(forKey: action.callUUID) else { return action.fail() }
    silence.removeValue(forKey: action.callUUID)?.cancel()
    answered = (action.callUUID, call)
    action.fulfill()
    hand()
  }

  func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
    let id = action.callUUID
    let call = ringing.removeValue(forKey: id) ?? (answered?.0 == id ? answered?.1 : nil)
    if answered?.0 == id { answered = nil }
    silence.removeValue(forKey: id)?.cancel()
    over.insert(id)
    action.fulfill()
    guard let call else { return }
    let task = UIApplication.shared.beginBackgroundTask()
    store.post(call.side, "answer", ["call": call.id, "accept": false]) { UIApplication.shared.endBackgroundTask(task) }
  }
}
