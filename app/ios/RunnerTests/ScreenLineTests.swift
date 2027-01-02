import CoreImage
import Foundation
import Testing
import WebRTC
import flutter_webrtc

/// The extension's end of the line (ScreenBroadcast/AppLine.swift, Shared/Frame.swift) against the library's.
struct ScreenLineTests {
  private final class Seen: NSObject, RTCVideoCapturerDelegate {
    let lock = NSLock()
    private var all: [(Int32, Int32, RTCVideoRotation)] = []
    var frames: [(Int32, Int32, RTCVideoRotation)] { lock.withLock { all } }
    func capturer(_ capturer: RTCVideoCapturer, didCapture frame: RTCVideoFrame) { lock.withLock { all.append((frame.width, frame.height, frame.rotation)) } }
  }

  private func jpeg(_ w: Int, _ h: Int, noisy: Bool) -> Data {
    let plain = CIImage(color: .black), image = noisy ? CIFilter(name: "CIRandomGenerator")!.outputImage! : plain
    return CIContext().jpegRepresentation(of: image.cropped(to: CGRect(x: 0, y: 0, width: w, height: h)), colorSpace: CGColorSpace(name: CGColorSpace.sRGB)!)!
  }

  @Test func everyPictureArrives() async throws {
    let path = "/tmp/line-\(UInt32.random(in: 0 ... .max))"
    let seen = Seen(), reader = FlutterSocketConnectionFrameReader(delegate: seen)
    let waiting = try #require(FlutterSocketConnection(filePath: path))
    reader.startCapture(with: waiting)
    let line = AppLine()
    #expect(line.open(patience: 2, path: path))

    let small = jpeg(296, 300, noisy: false), big = jpeg(588, 1280, noisy: true)
    #expect(small.count < Frame.least && big.count > 100_000, "one that fits into the first reading, and one that does not")
    // at once, one right after the other
    for _ in 0..<5 {
      #expect(line.send(Frame.pack(jpeg: small, width: 296, height: 300, orientation: 1)))
      #expect(line.send(Frame.pack(jpeg: big, width: 588, height: 1280, orientation: 6)))
    }
    for _ in 0..<50 where seen.frames.count < 10 { try await Task.sleep(nanoseconds: 100_000_000) }
    #expect(seen.frames.count == 10)
    #expect(seen.frames.allSatisfy { ($0.0, $0.1) == ($0.2 == ._0 ? (296, 300) : (588, 1280)) })
    #expect(seen.frames.map(\.2) == (0..<10).map { $0 % 2 == 0 ? ._0 : ._270 })

    reader.stopCapture()
    try await Task.sleep(nanoseconds: 200_000_000)
    // the app let go: the next picture or the one after says so, and it does not end this program
    let open = (0..<3).allSatisfy { _ in line.send(Frame.pack(jpeg: big, width: 588, height: 1280, orientation: 1)) }
    #expect(!open && !line.isOpen)
  }

  @Test func nobodyWaits() {
    #expect(!AppLine().open(patience: 0.3, path: "/tmp/nobody"))
  }
}
