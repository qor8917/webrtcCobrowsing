import AVFoundation
import AudioToolbox
import Flutter

/// What a caller hears until the other side answers, what is heard when a call is over, and the ringing while the page is in
/// front (web/phone.js). An app cannot play the iPhone's own ringtone: this one is ours. An iPhone has one volume for a call
/// and everything else, so there is nothing to choose as on Android (Sound.kt).
final class Tones {
  private let bells = Voice(), tones = Voice()
  private var ringing = false
  private var shaking: Timer?
  private var dialling = false
  private var noBell: Timer?
  private var noDial: Timer?

  func connect(_ messenger: FlutterBinaryMessenger) {
    FlutterMethodChannel(name: "cobrowse/sound", binaryMessenger: messenger).setMethodCallHandler { [self] call, result in
      switch call.method {
      case "bell": bell(call.arguments as? Bool == true)
      case "tone":
        let a = call.arguments as? [String: Any]
        tone(a?["kind"] as? String, Self.notes(a?["notes"]), every: (a?["every"] as? NSNumber)?.intValue)
      case "look": return result(["mode": "call", "uses": [String](), "aec": true] as [String: Any])
      case "reset":
        bell(false)
        if dialling { tone(nil, [], every: nil) }
      default: return result(FlutterMethodNotImplemented)
      }
      result(nil)
    }
  }

  /// The page says so again every two seconds while it rings: one that hangs does not ring on.
  private func bell(_ on: Bool) {
    noBell?.invalidate()
    guard on else {
      bells.stop()
      ringing = false
      shaking?.invalidate()
      shaking = nil
      Calls.shared.pageStopped()
      return
    }
    noBell = .scheduledTimer(withTimeInterval: 7, repeats: false) { [weak self] _ in self?.bell(false) }
    if Calls.shared.rings { // the iPhone does
      bells.stop()
      ringing = false
      shaking?.invalidate()
      shaking = nil
      return
    }
    guard !ringing else { return }
    ringing = true
    bells.play(Self.ring, every: 2400, .soloAmbient) // silent when the switch at the side says so
    AudioServicesPlaySystemSound(kSystemSoundID_Vibrate)
    shaking = .scheduledTimer(withTimeInterval: 2.4, repeats: true) { _ in AudioServicesPlaySystemSound(kSystemSoundID_Vibrate) }
  }
  private static let ring: [(Double, Int)] = [(783.99, 0), (1046.5, 130), (1318.51, 260), (1046.5, 390), (783.99, 800), (1046.5, 930), (1318.51, 1060), (1567.98, 1190)]

  /// "dial" is said again every second while it lasts, like the bell; "end" plays to its end, also when the page goes away.
  private func tone(_ kind: String?, _ notes: [(Double, Int)], every: Int?) {
    noDial?.invalidate()
    if kind == "dial" {
      noDial = .scheduledTimer(withTimeInterval: 10, repeats: false) { [weak self] _ in self?.tone(nil, [], every: nil) }
      if dialling { return }
    }
    tones.stop()
    dialling = kind == "dial"
    if !notes.isEmpty { tones.play(notes, every: every, .playback) }
  }

  static func notes(_ raw: Any?) -> [(Double, Int)] {
    (raw as? [[NSNumber]] ?? []).compactMap { $0.count == 2 ? ($0[0].doubleValue, $0[1].intValue) : nil }
  }

  static let rate = 48_000

  /// As Tones.kt: each note is struck and dies away; two octaves above it a short knock, as wood makes. What rings on at the end
  /// of a round goes into the next one.
  static func marimba(_ notes: [(Double, Int)], every: Int?) -> [Int16] {
    guard !notes.isEmpty else { return [] }
    let tail = rate * 6 / 5
    let size = every.map { rate * min(max($0, 500), 10_000) / 1000 } ?? notes.map { rate * $0.1 / 1000 }.max()! + tail
    var sum = [Double](repeating: 0, count: size)
    for (hz, at) in notes {
      let start = rate * at / 1000
      for i in 0..<tail {
        let t = Double(i) / Double(rate)
        let wave = sin(2 * .pi * hz * t) * exp(-t / 0.21) + 0.15 * sin(8 * .pi * hz * t) * exp(-t / 0.035)
        let gently = min(1, t / 0.006) * min(1, Double(tail - i) / (Double(rate) * 0.05)) // no click at either end
        if start + i < size || every != nil { sum[(start + i) % size] += wave * gently * 0.4 }
      }
    }
    return sum.map { Int16(max(-1, min(1, $0)) * Double(Int16.max)) }
  }

  static func wav(_ samples: [Int16]) -> Data {
    var d = Data()
    func put<T: FixedWidthInteger>(_ n: T) { withUnsafeBytes(of: n.littleEndian) { d.append(contentsOf: $0) } }
    let bytes = UInt32(samples.count * 2)
    d.append(contentsOf: Array("RIFF".utf8)); put(36 + bytes); d.append(contentsOf: Array("WAVEfmt ".utf8))
    put(UInt32(16)); put(UInt16(1)); put(UInt16(1)); put(UInt32(rate)); put(UInt32(rate * 2)); put(UInt16(2)); put(UInt16(16))
    d.append(contentsOf: Array("data".utf8)); put(bytes)
    samples.withUnsafeBytes { d.append(contentsOf: $0) }
    return d
  }
}

/// One sound at a time. iOS may take a while to start the sound: not on the thread that draws.
private final class Voice {
  private static let work = DispatchQueue(label: "tones", qos: .userInitiated)
  private var player: AVAudioPlayer?

  func stop() { Self.work.async { [self] in player?.stop(); player = nil } }

  /// Without its sound a call still works.
  func play(_ notes: [(Double, Int)], every: Int?, _ category: AVAudioSession.Category) {
    Self.work.async { [self] in
      player?.stop()
      let session = AVAudioSession.sharedInstance()
      try? session.setCategory(category, options: category == .playback ? .mixWithOthers : [])
      try? session.setActive(true)
      player = try? AVAudioPlayer(data: Tones.wav(Tones.marimba(notes, every: every)))
      player?.numberOfLoops = every == nil ? 0 : -1
      player?.play()
    }
  }
}
