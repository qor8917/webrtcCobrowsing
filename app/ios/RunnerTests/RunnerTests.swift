import CoreImage
import Foundation
import Testing

@testable import Runner

struct RunnerTests {
  private func store() -> RingStore { RingStore(saved: UserDefaults(suiteName: UUID().uuidString)!) }

  @Test func whatTheServerSealedIsReadHere() {
    // made by server/fcm.js seal() with this key
    let s = store()
    s.saved.set("BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=", forKey: "ring key")
    let m = s.open("igOiC1M1J9LOuS7zttyTGgeTwgZlbZUW4UrczwvNSPcTUAVgIFDHDulK0GHrk4MAIVfm35WlhX62nOK9bY/z4NR4mckm70+c1Z7P6msn8J5F3pekdKr8qIDnVQAl/O90j89Dpj3E6IaEWjiZ/Udg+TSqZycN6jFcoe9QQA==")
    #expect(m?["call"] as? String == "3f2b8c1e-0000-4000-8000-000000000001")
    #expect(m?["name"] as? String == "김고객")
    #expect(s.open("AAAA") == nil)
    #expect(store().open("igOiC1M1J9LOuS7zttyTGgeTwgZlbZUW4UrczwvNSPcTUAVgIFDHDulK0GHrk4MAIVfm35WlhX62nOK9bY/z4NR4mckm70+c1Z7P6msn8J5F3pekdKr8qIDnVQAl/O90j89Dpj3E6IaEWjiZ/Udg+TSqZycN6jFcoe9QQA==") == nil)
  }

  @Test func theKeyStaysTheSame() {
    let s = store(), key = s.key
    #expect(s.key == key && key.count == 44 && Data(base64Encoded: key)?.count == 32)
  }

  @Test func whichOfApplesServers() {
    #expect(Calls.way(in: Data("<key>aps-environment</key>\n\t\t<string>development</string>".utf8)) == "sandbox")
    #expect(Calls.way(in: Data("<key>aps-environment</key><string>production</string>".utf8)) == "production")
  }

  @Test func aRoundOfTheTuneHasNoSeam() {
    let round = Tones.marimba([(523.25, 0), (1046.5, 630)], every: 3000)
    #expect(round.count == 3 * Tones.rate)
    #expect(round.map { abs(Int($0)) }.max()! > 5000)
    #expect(abs(Int(round.first!) - Int(round.last!)) < 200)
    #expect(Tones.wav(round).count == 44 + 2 * round.count)
    #expect(Tones.marimba([], every: nil).isEmpty)
  }

  @Test func picturesAreMadeSmallerWithEvenSides() {
    #expect(Frame.size(1206, 2622) == (588, 1280))
    #expect(Frame.size(640, 481) == (640, 480))
  }

  @Test func aSmallPictureFillsTheFirstReading() {
    let all = Frame.pack(jpeg: Data([1, 2, 3]), width: 588, height: 1280, orientation: 1)
    #expect(all.count > Frame.least)
    let text = String(decoding: all.prefix(140), as: UTF8.self)
    #expect(text.hasPrefix("HTTP/1.1 200 OK\r\nContent-Length: \(Frame.least)\r\nBuffer-Width: 588\r\nBuffer-Height: 1280\r\nBuffer-Orientation: 1\r\n\r\n"))
  }
}
